import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type Redis from 'ioredis';
import { enqueueForTenant } from '../../common/tenant/tenant-jobs';
import { REDIS } from '../../infra/redis/redis.module';
// Cliente de sistema (permitido em modules/scheduling): lê só ids e a pausa das filas, entre sub-contas.
import { SystemPrismaService } from '../../prisma/system-prisma.service';
import {
  FILL_QUEUE_JOB,
  type FillQueueJob,
  fillQueueJobId,
  QUEUES_JOB_OPTIONS,
  QUEUES_QUEUE,
} from '../queues/queue-jobs';
import { queuesSweepKey } from './scheduler-keys';

const HOUR_MS = 60 * 60_000;
const BATCH_SIZE = 500;
const SWEEP_DONE_TTL_SECONDS = 3 * 60 * 60;
const ENQUEUE_TIMEOUT_MS = 3_000;

/**
 * Extensão diária das filas evergreen (FIL-03.1, seção 3.4): uma vez por hora, lê com o
 * `crm_system` as filas não pausadas de sub-contas ativas e enfileira `queues:fill` com o tenant. O `jobId` por fila e dia
 * UTC faz cada fila andar o horizonte uma vez por dia; quem cria os posts é o worker, com RLS, e a
 * unicidade (`queue_id`, `queue_slot_at`) no banco garante o resto (FIL-NF2).
 */
@Injectable()
export class QueuesSweepService {
  private readonly logger = new Logger(QueuesSweepService.name);
  private running: Promise<void> | undefined;

  constructor(
    private readonly system: SystemPrismaService,
    @InjectQueue(QUEUES_QUEUE) private readonly queue: Queue<FillQueueJob>,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Chamado a cada ciclo do scheduler; varre uma vez por hora. Nunca rejeita. */
  runIfDue(now = new Date()): Promise<void> {
    this.running ??= this.run(now)
      .catch((error: unknown) => {
        this.logger.warn(`varredura das filas falhou: ${error instanceof Error ? error.message : error}`);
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
    if (await this.redis.exists(queuesSweepKey(hour))) return;
    const day = now.toISOString().slice(0, 10);
    let count = 0;
    let afterId: string | undefined;
    for (;;) {
      const batch = await this.system.contentQueue.findMany({
        // Sub-conta arquivada não ganha posts novos, como na varredura dos relatórios.
        where: {
          pausedAt: null,
          location: { status: 'ACTIVE' },
          ...(afterId && { id: { gt: afterId } }),
        },
        select: { id: true, locationId: true, location: { select: { agencyId: true } } },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
      });
      for (const queue of batch) {
        await this.enqueue(
          { agencyId: queue.location.agencyId, locationId: queue.locationId, queueId: queue.id },
          fillQueueJobId(queue.id, day),
        );
        count += 1;
      }
      if (batch.length < BATCH_SIZE) break;
      afterId = batch[batch.length - 1]!.id;
    }
    await this.redis.set(queuesSweepKey(hour), now.toISOString(), 'EX', SWEEP_DONE_TTL_SECONDS);
    this.logger.log({ msg: 'queues_sweep', hour, queues: count });
  }

  /** Redis fora não pode deixar a varredura pendurada. */
  private async enqueue(data: FillQueueJob, jobId: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout ao enfileirar a fila')), ENQUEUE_TIMEOUT_MS);
    });
    const queue = {
      add: (name: string, payload: FillQueueJob, opts?: { jobId?: string }) =>
        this.queue.add(name, payload, { ...QUEUES_JOB_OPTIONS, ...opts }),
    };
    try {
      await Promise.race([enqueueForTenant(queue, FILL_QUEUE_JOB, data, { jobId }), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
