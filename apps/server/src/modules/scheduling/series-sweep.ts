import { addDays, SERIES_HORIZON_DAYS } from '@crmsociais/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type Redis from 'ioredis';
import { enqueueForTenant } from '../../common/tenant/tenant-jobs';
import { REDIS } from '../../infra/redis/redis.module';
// Cliente de sistema (permitido em modules/scheduling): lê só ids e datas das séries, entre sub-contas.
import { SystemPrismaService } from '../../prisma/system-prisma.service';
import {
  MATERIALIZE_SERIES_JOB,
  type MaterializeSeriesJob,
  materializeSeriesJobId,
  SERIES_JOB_OPTIONS,
  SERIES_QUEUE,
} from '../posts/series-queue';
import { seriesSweepKey } from './scheduler-keys';

const HOUR_MS = 60 * 60_000;
const BATCH_SIZE = 500;
const SWEEP_DONE_TTL_SECONDS = 3 * 60 * 60;
const ENQUEUE_TIMEOUT_MS = 3_000;

const dateText = (value: Date) => value.toISOString().slice(0, 10);

/**
 * Extensão diária das séries (LOP-02.2, seção 3.4): uma vez por hora, lê com o `crm_system` as
 * séries não encerradas com o horizonte atrás de hoje (UTC) + 56 dias e sem data final já alcançada,
 * e enfileira `series:materialize` com o tenant. Quem cria as ocorrências é o worker, com RLS; o
 * `jobId` por horizonte evita duplicar, e a unicidade no banco garante o resto (LOP-NF3).
 */
@Injectable()
export class SeriesSweepService {
  private readonly logger = new Logger(SeriesSweepService.name);
  private running: Promise<void> | undefined;

  constructor(
    private readonly system: SystemPrismaService,
    @InjectQueue(SERIES_QUEUE) private readonly queue: Queue<MaterializeSeriesJob>,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Chamado a cada ciclo do scheduler; varre uma vez por hora. Nunca rejeita. */
  runIfDue(now = new Date()): Promise<void> {
    this.running ??= this.run(now)
      .catch((error: unknown) => {
        this.logger.warn(`varredura das séries falhou: ${error instanceof Error ? error.message : error}`);
      })
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  /** O desligamento espera a varredura em andamento. */
  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  private async run(now: Date): Promise<void> {
    const hour = Math.floor(now.getTime() / HOUR_MS);
    if (await this.redis.exists(seriesSweepKey(hour))) return;
    const horizon = new Date(`${addDays(dateText(now), SERIES_HORIZON_DAYS)}T00:00:00.000Z`);
    let count = 0;
    let afterId: string | undefined;
    for (;;) {
      const batch = await this.system.postSeries.findMany({
        where: {
          endedAt: null,
          materializedUntil: { lt: horizon },
          OR: [{ untilOn: null }, { untilOn: { gt: this.system.postSeries.fields.materializedUntil } }],
          ...(afterId && { id: { gt: afterId } }),
        },
        select: {
          id: true,
          locationId: true,
          materializedUntil: true,
          location: { select: { agencyId: true } },
        },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
      });
      for (const series of batch) {
        await this.enqueue(
          {
            agencyId: series.location.agencyId,
            locationId: series.locationId,
            seriesId: series.id,
          },
          materializeSeriesJobId(series.id, dateText(series.materializedUntil)),
        );
        count += 1;
      }
      if (batch.length < BATCH_SIZE) break;
      afterId = batch[batch.length - 1]!.id;
    }
    await this.redis.set(seriesSweepKey(hour), now.toISOString(), 'EX', SWEEP_DONE_TTL_SECONDS);
    this.logger.log({ msg: 'series_sweep', hour, series: count });
  }

  /** Redis fora não pode deixar a varredura pendurada. */
  private async enqueue(data: MaterializeSeriesJob, jobId: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout ao enfileirar a série')), ENQUEUE_TIMEOUT_MS);
    });
    const queue = {
      add: (name: string, payload: MaterializeSeriesJob, opts?: { jobId?: string }) =>
        this.queue.add(name, payload, { ...SERIES_JOB_OPTIONS, ...opts }),
    };
    try {
      await Promise.race([enqueueForTenant(queue, MATERIALIZE_SERIES_JOB, data, { jobId }), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
