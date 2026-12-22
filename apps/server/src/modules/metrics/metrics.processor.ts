import { METRIC_LADDER_STAGES, UuidSchema } from '@crmsociais/shared';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';
import { z } from 'zod';
import { processInTenant } from '../../common/tenant/tenant-jobs';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { HISTORY_ACCOUNT_DAYS_JOB, HISTORY_PAGE_JOB, type HistoryJob } from '../history/history-queue';
import { type HistoryOutcome, HistoryRunner } from '../history/history-runner.service';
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

/** Passos da importação do histórico (spec 15): só ids, o resto fica no banco (HIS-05.3). */
export const HistoryJobSchema = z.strictObject({
  agencyId: UuidSchema,
  locationId: UuidSchema,
  importId: UuidSchema,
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
    private readonly history: HistoryRunner,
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

  process(job: Job<MetricsJob | HistoryJob>): Promise<CollectOutcome | HistoryOutcome> {
    return processInTenant(job, async () => {
      if (job.name === COLLECT_POST_JOB)
        return this.collect.collectPost(CollectPostJobSchema.parse(job.data));
      if (job.name === COLLECT_ACCOUNT_JOB) {
        const data = CollectAccountJobSchema.parse(job.data);
        const outcome = await this.collect.collectAccount(data);
        // HIS-04.1: novos posts nativos junto com a coleta diária que deu certo.
        if (outcome === 'COLLECTED' || outcome === 'PERMISSION_MISSING') await this.history.detectNew(data);
        return outcome;
      }
      if (job.name === HISTORY_PAGE_JOB || job.name === HISTORY_ACCOUNT_DAYS_JOB) {
        return this.history.step(HistoryJobSchema.parse(job.data));
      }
      throw new Error(`job de métricas desconhecido: ${job.name}`);
    });
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<MetricsJob | HistoryJob> | undefined, error: Error) {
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
