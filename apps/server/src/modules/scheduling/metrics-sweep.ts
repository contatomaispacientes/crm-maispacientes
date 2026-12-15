import {
  METRIC_COLLECT_MAX_AGE_DAYS,
  METRIC_PLATFORMS,
  METRIC_STAGE_OFFSETS,
  dueMetricStage,
} from '@crmsociais/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type Redis from 'ioredis';
import { enqueueForTenant } from '../../common/tenant/tenant-jobs';
import { REDIS } from '../../infra/redis/redis.module';
// Cliente de sistema (permitido em modules/scheduling): lê só ids, marcos e horários, entre sub-contas.
import { SystemPrismaService } from '../../prisma/system-prisma.service';
import {
  COLLECT_ACCOUNT_JOB,
  COLLECT_POST_JOB,
  METRICS_JOB_OPTIONS,
  METRICS_QUEUE,
  type MetricsJob,
  collectAccountJobId,
  collectPostJobId,
} from '../metrics/metrics-queue';
import { metricsSweepKey } from './scheduler-keys';

/** Intervalo da varredura das coletas (spec 04, 4.5). */
export const METRICS_SWEEP_INTERVAL_MS = 5 * 60_000;
const BATCH_SIZE = 500;
const SWEEP_DONE_TTL_SECONDS = 2 * 60 * 60;
const ENQUEUE_TIMEOUT_MS = 3_000;
const DAY_MS = 86_400_000;

const tenant = (row: { locationId: string; location: { agencyId: string } }) => ({
  agencyId: row.location.agencyId,
  locationId: row.locationId,
});

/** Lê em lotes por id, para varrer qualquer volume sem carregar tudo. */
async function forEachBatch<T extends { id: string }>(
  fetch: (afterId: string | undefined, take: number) => Promise<T[]>,
  handle: (row: T) => Promise<boolean>,
): Promise<number> {
  let count = 0;
  let afterId: string | undefined;
  for (;;) {
    const batch = await fetch(afterId, BATCH_SIZE);
    for (const row of batch) if (await handle(row)) count += 1;
    if (batch.length < BATCH_SIZE) return count;
    afterId = batch[batch.length - 1]!.id;
  }
}

/**
 * Varredura das coletas de métricas (MET-01.1, MET-01.3, MET-01.5, MET-02.1). Só escolhe ids e
 * enfileira com o tenant; quem confere de novo e grava é o worker, com RLS. Conta fora de `ACTIVE`
 * não entra (MET-01.5). A marca no Redis é gravada depois de tudo enfileirado; o `jobId` evita
 * duplicar quando a varredura se repete.
 */
@Injectable()
export class MetricsSweepService {
  private readonly logger = new Logger(MetricsSweepService.name);
  private running: Promise<void> | undefined;

  constructor(
    private readonly system: SystemPrismaService,
    @InjectQueue(METRICS_QUEUE) private readonly queue: Queue<MetricsJob>,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Chamado a cada ciclo do scheduler; varre uma vez a cada 5 min. Nunca rejeita. */
  runIfDue(now = new Date()): Promise<void> {
    this.running ??= this.run(now)
      .catch((error: unknown) => {
        this.logger.warn(`varredura das métricas falhou: ${error instanceof Error ? error.message : error}`);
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
    const bucket = Math.floor(now.getTime() / METRICS_SWEEP_INTERVAL_MS);
    if (await this.redis.exists(metricsSweepKey(bucket))) return;
    const posts = await this.sweepPosts(now);
    const accounts = await this.sweepAccounts(now);
    await this.redis.set(metricsSweepKey(bucket), now.toISOString(), 'EX', SWEEP_DONE_TTL_SECONDS);
    this.logger.log({ msg: 'metrics_sweep', bucket, posts, accounts });
  }

  /** Destinos das quatro redes (`METRIC_PLATFORMS`) publicados há 1 h a 8 dias, com marco devido e sem espera pendente. */
  private sweepPosts(now: Date): Promise<number> {
    return forEachBatch(
      (afterId, take) =>
        this.system.postTarget.findMany({
          where: {
            status: 'PUBLISHED',
            platform: { in: [...METRIC_PLATFORMS] },
            publishedAt: {
              gte: new Date(now.getTime() - METRIC_COLLECT_MAX_AGE_DAYS * DAY_MS),
              lte: new Date(now.getTime() - METRIC_STAGE_OFFSETS.T1H),
            },
            account: { status: 'ACTIVE' },
            OR: [
              { metrics: { is: null } },
              {
                metrics: {
                  is: { done: false, OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
                },
              },
            ],
            ...(afterId && { id: { gt: afterId } }),
          },
          select: {
            id: true,
            locationId: true,
            publishedAt: true,
            location: { select: { agencyId: true } },
            metrics: { select: { stage: true, nextAttemptAt: true } },
          },
          orderBy: { id: 'asc' },
          take,
        }),
      async (target) => {
        const stage = dueMetricStage(target.publishedAt!, now, target.metrics?.stage ?? null);
        if (!stage) return false;
        await this.enqueue(
          COLLECT_POST_JOB,
          { ...tenant(target), targetId: target.id, stage },
          collectPostJobId(target.id, stage, target.metrics?.nextAttemptAt ?? null),
        );
        return true;
      },
    );
  }

  /** Contas `ACTIVE` das quatro redes sem sincronização ou com a coleta diária vencida. */
  private sweepAccounts(now: Date): Promise<number> {
    return forEachBatch(
      (afterId, take) =>
        this.system.socialAccount.findMany({
          where: {
            status: 'ACTIVE',
            platform: { in: [...METRIC_PLATFORMS] },
            OR: [{ metricSync: { is: null } }, { metricSync: { is: { nextRunAt: { lte: now } } } }],
            ...(afterId && { id: { gt: afterId } }),
          },
          select: { id: true, locationId: true, location: { select: { agencyId: true } } },
          orderBy: { id: 'asc' },
          take,
        }),
      async (account) => {
        await this.enqueue(
          COLLECT_ACCOUNT_JOB,
          { ...tenant(account), accountId: account.id },
          collectAccountJobId(account.id, now),
        );
        return true;
      },
    );
  }

  /** Redis fora não pode deixar a varredura pendurada. */
  private async enqueue(name: string, data: MetricsJob, jobId: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout ao enfileirar ${name}`)), ENQUEUE_TIMEOUT_MS);
    });
    const queue = {
      add: (jobName: string, payload: MetricsJob, opts?: { jobId?: string }) =>
        this.queue.add(jobName, payload, { ...METRICS_JOB_OPTIONS, ...opts }),
    };
    try {
      await Promise.race([enqueueForTenant(queue, name, data, { jobId }), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
