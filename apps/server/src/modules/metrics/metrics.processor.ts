import { METRIC_LADDER_STAGES, UuidSchema } from '@crmsociais/shared';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';
import { z } from 'zod';
import { processInTenant } from '../../common/tenant/tenant-jobs';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { type CollectOutcome, MetricsCollectService } from './collect.service';
import { COLLECT_ACCOUNT_JOB, COLLECT_POST_JOB, METRICS_QUEUE, type MetricsJob } from './metrics-queue';

/** Payloads só com ids (MET-NF3). `strictObject`: um campo a mais (um token) é recusado. */
export const CollectPostJobSchema = z.strictObject({
  agencyId: UuidSchema,
  locationId: UuidSchema,
  targetId: UuidSchema,
  stage: z.enum(METRIC_LADDER_STAGES),
});
export const CollectAccountJobSchema = z.strictObject({
  agencyId: UuidSchema,
  locationId: UuidSchema,
  accountId: UuidSchema,
});

/** Janela do limitador da fila (`METRICS_QUEUE_RATE` coletas por minuto). */
export const METRICS_RATE_WINDOW_MS = 60_000;

/**
 * Consumidor da fila `metrics` (processo worker). Nasce parado (`autorun: false`): a concorrência e o
 * limitador vêm do ambiente validado e são aplicados antes do primeiro job. O payload é conferido
 * com o schema estrito do job (só ids, MET-NF3) dentro do contexto do tenant do job.
 */
@Processor(METRICS_QUEUE, { autorun: false })
export class MetricsProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger('MetricsProcessor');

  constructor(
    private readonly collect: MetricsCollectService,
    @Inject(ENV) private readonly env: Env,
  ) {
    super();
  }

  onApplicationBootstrap() {
    const worker = this.worker;
    worker.concurrency = this.env.METRICS_CONCURRENCY;
    Object.assign(worker.opts, {
      limiter: { max: this.env.METRICS_QUEUE_RATE, duration: METRICS_RATE_WINDOW_MS },
    });
    worker.run().catch((error: unknown) => {
      this.logger.error(`worker de métricas parou: ${error instanceof Error ? error.message : error}`);
    });
  }

  process(job: Job<MetricsJob>): Promise<CollectOutcome> {
    return processInTenant(job, () => {
      if (job.name === COLLECT_POST_JOB)
        return this.collect.collectPost(CollectPostJobSchema.parse(job.data));
      if (job.name === COLLECT_ACCOUNT_JOB) {
        return this.collect.collectAccount(CollectAccountJobSchema.parse(job.data));
      }
      return Promise.reject(new Error(`job de métricas desconhecido: ${job.name}`));
    });
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<MetricsJob> | undefined, error: Error) {
    this.logger.warn({
      msg: 'metrics_job_failed',
      jobId: job?.id,
      job: job?.name,
      locationId: job?.data.locationId,
      error: error.name,
    });
  }

  @OnWorkerEvent('error')
  onError(error: Error) {
    this.logger.warn(`worker de métricas: ${error.message}`);
  }
}
