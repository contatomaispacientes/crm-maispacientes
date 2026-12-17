import { ALERTS_LOCAL_HOUR, localDate, zonedParts } from '@crmsociais/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type Redis from 'ioredis';
import { enqueueForTenant } from '../../common/tenant/tenant-jobs';
import { REDIS } from '../../infra/redis/redis.module';
// Cliente de sistema (permitido em modules/scheduling): lê só ids, agência e fuso, entre sub-contas.
import { SystemPrismaService } from '../../prisma/system-prisma.service';
import {
  ALERTS_CHECK_JOB,
  ALERTS_JOB_OPTIONS,
  ALERTS_QUEUE,
  type AlertsCheckJob,
  alertsJobId,
} from '../alerts/alerts-queue';
import { alertsSweepKey } from './scheduler-keys';

const HOUR_MS = 60 * 60_000;
const BATCH_SIZE = 500;
const SWEEP_DONE_TTL_SECONDS = 3 * 60 * 60;
const ENQUEUE_TIMEOUT_MS = 5_000;

/**
 * Alertas da spec 13 (seção 3.5, ADR-029): uma vez por hora, lê com o `crm_system` as sub-contas
 * `ACTIVE` e enfileira a conferência do dia de quem já passou das 09:00 locais. Uma hora sem
 * varredura (deploy, troca de líder) ou um fuso de meia hora não perdem o dia: a varredura seguinte
 * do mesmo dia local enfileira. O `jobId` por sub-conta e dia (guardado 2 dias, mais que o resto do
 * dia), a marca da hora no Redis e a `dedupe_key` da notificação impedem alerta repetido (MTA-NF2);
 * quem confere e notifica é o worker, com RLS.
 */
@Injectable()
export class AlertsSweepService {
  private readonly logger = new Logger(AlertsSweepService.name);
  private running: Promise<void> | undefined;

  constructor(
    private readonly system: SystemPrismaService,
    @InjectQueue(ALERTS_QUEUE) private readonly queue: Queue<AlertsCheckJob>,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Chamado a cada ciclo do scheduler; varre uma vez por hora. Nunca rejeita. */
  runIfDue(now = new Date()): Promise<void> {
    this.running ??= this.run(now)
      .catch((error: unknown) => {
        this.logger.warn(`varredura dos alertas falhou: ${error instanceof Error ? error.message : error}`);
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
    if (await this.redis.exists(alertsSweepKey(hour))) return;
    let count = 0;
    let afterId: string | undefined;
    for (;;) {
      const batch = await this.system.location.findMany({
        where: { status: 'ACTIVE', ...(afterId && { id: { gt: afterId } }) },
        select: { id: true, agencyId: true, timezone: true },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
      });
      const due = batch.filter((l) => zonedParts(now, l.timezone).hour >= ALERTS_LOCAL_HOUR);
      if (due.length > 0) {
        // Em paralelo dentro do lote: 1.000 sub-contas em poucos segundos (MTA-NF2).
        await this.enqueueAll(
          due.map((l) => ({ agencyId: l.agencyId, locationId: l.id, localDate: localDate(now, l.timezone) })),
        );
        count += due.length;
      }
      if (batch.length < BATCH_SIZE) break;
      afterId = batch[batch.length - 1]!.id;
    }
    await this.redis.set(alertsSweepKey(hour), now.toISOString(), 'EX', SWEEP_DONE_TTL_SECONDS);
    this.logger.log({ msg: 'alerts_sweep', hour, enqueued: count });
  }

  /** Redis fora não pode deixar a varredura pendurada. */
  private async enqueueAll(jobs: AlertsCheckJob[]): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout ao enfileirar os alertas')), ENQUEUE_TIMEOUT_MS);
    });
    const queue = {
      add: (name: string, payload: AlertsCheckJob, opts?: { jobId?: string }) =>
        this.queue.add(name, payload, { ...ALERTS_JOB_OPTIONS, ...opts }),
    };
    try {
      await Promise.race([
        Promise.all(
          jobs.map((data) =>
            enqueueForTenant(queue, ALERTS_CHECK_JOB, data, {
              jobId: alertsJobId(data.locationId, data.localDate),
            }),
          ),
        ),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
