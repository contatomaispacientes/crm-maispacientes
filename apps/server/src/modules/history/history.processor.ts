import { UuidSchema } from '@crmsociais/shared';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job } from 'bullmq';
import { z } from 'zod';
import { processInTenant } from '../../common/tenant/tenant-jobs';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import {
  HISTORY_ACCOUNT_DAYS_JOB,
  HISTORY_DETECT_JOB,
  HISTORY_PAGE_JOB,
  HISTORY_QUEUE,
  type HistoryDetectJob,
  type HistoryJob,
} from './history-queue';
import { type DetectOutcome, type HistoryOutcome, HistoryRunner } from './history-runner.service';

/** Passos da importação (spec 15): só ids, o resto fica no banco (HIS-05.3). */
export const HistoryJobSchema = z.strictObject({
  agencyId: UuidSchema,
  locationId: UuidSchema,
  importId: UuidSchema,
});

/** Página da detecção diária (HIS-04): ids, o `since` da rodada, o cursor da rede e contagens. */
export const HistoryDetectJobSchema = z.strictObject({
  agencyId: UuidSchema,
  locationId: UuidSchema,
  accountId: UuidSchema,
  since: z.iso.datetime(),
  cursor: z.string().min(1).max(2048).nullable(),
  imported: z.int().min(0).max(1000),
  latest: z.iso.datetime().nullable(),
});

/** Janela do limitador da fila (`HISTORY_QUEUE_RATE` jobs por minuto). */
export const HISTORY_RATE_WINDOW_MS = 60_000;
/** Um job de cada vez (HIS-05.5): a importação nunca ocupa mais que uma vaga de chamadas às redes. */
export const HISTORY_CONCURRENCY = 1;

/**
 * Consumidor da fila `history` (processo worker). Nasce parado (`autorun: false`): o limitador vem do
 * ambiente validado e é aplicado antes do primeiro job.
 */
@Processor(HISTORY_QUEUE, { autorun: false })
export class HistoryProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger('HistoryProcessor');

  constructor(
    private readonly runner: HistoryRunner,
    @Inject(ENV) private readonly env: Env,
  ) {
    super();
  }

  onApplicationBootstrap() {
    const worker = this.worker;
    worker.concurrency = HISTORY_CONCURRENCY;
    Object.assign(worker.opts, {
      limiter: { max: this.env.HISTORY_QUEUE_RATE, duration: HISTORY_RATE_WINDOW_MS },
    });
    worker.run().catch((error: unknown) => {
      this.logger.error(`worker do histórico parou: ${error instanceof Error ? error.message : error}`);
    });
  }

  process(job: Job<HistoryJob | HistoryDetectJob>): Promise<HistoryOutcome | DetectOutcome> {
    return processInTenant<HistoryJob | HistoryDetectJob, HistoryOutcome | DetectOutcome>(job, () => {
      if (job.name === HISTORY_PAGE_JOB || job.name === HISTORY_ACCOUNT_DAYS_JOB) {
        return this.runner.step(HistoryJobSchema.parse(job.data));
      }
      if (job.name === HISTORY_DETECT_JOB) return this.runner.detect(HistoryDetectJobSchema.parse(job.data));
      throw new Error(`job do histórico desconhecido: ${job.name}`);
    });
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<HistoryJob | HistoryDetectJob> | undefined, error: Error) {
    this.logger.warn({
      msg: 'history_job_failed',
      jobId: job?.id,
      job: job?.name,
      locationId: job?.data.locationId,
      error: error.name,
    });
  }

  @OnWorkerEvent('error')
  onError(error: Error) {
    this.logger.warn(`worker do histórico: ${error.message}`);
  }
}
