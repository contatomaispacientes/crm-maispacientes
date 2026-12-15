import { UuidSchema } from '@crmsociais/shared';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { z } from 'zod';
import { processInTenant } from '../../common/tenant/tenant-jobs';
import { MATERIALIZE_SERIES_JOB, type MaterializeSeriesJob, SERIES_QUEUE } from './series-queue';
import { type MaterializeResult, SeriesService } from './series.service';

/** Payload só com ids. `strictObject`: um campo a mais é recusado. */
export const MaterializeSeriesJobSchema = z.strictObject({
  agencyId: UuidSchema,
  locationId: UuidSchema,
  seriesId: UuidSchema,
});

/**
 * Consumidor da fila `series` (processo worker, LOP-02.2): abre o contexto do tenant do job e
 * materializa as ocorrências que faltam, sob RLS.
 */
@Processor(SERIES_QUEUE)
export class SeriesProcessor extends WorkerHost {
  private readonly logger = new Logger('SeriesProcessor');

  constructor(private readonly series: SeriesService) {
    super();
  }

  process(job: Job<MaterializeSeriesJob>): Promise<MaterializeResult> {
    return processInTenant(job, () => {
      if (job.name !== MATERIALIZE_SERIES_JOB) {
        return Promise.reject(new Error(`job de série desconhecido: ${job.name}`));
      }
      const { locationId, seriesId } = MaterializeSeriesJobSchema.parse(job.data);
      return this.series.materialize(locationId, seriesId);
    });
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<MaterializeSeriesJob> | undefined, error: Error) {
    this.logger.warn({
      msg: 'series_job_failed',
      jobId: job?.id,
      locationId: job?.data.locationId,
      error: error.name,
    });
  }

  @OnWorkerEvent('error')
  onError(error: Error) {
    this.logger.warn(`worker de séries: ${error.message}`);
  }
}
