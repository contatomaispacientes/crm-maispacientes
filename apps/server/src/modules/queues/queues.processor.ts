import { UuidSchema } from '@crmsociais/shared';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { z } from 'zod';
import { processInTenant } from '../../common/tenant/tenant-jobs';
import { FILL_QUEUE_JOB, type FillQueueJob, QUEUES_QUEUE } from './queue-jobs';
import { type FillResult, QueueFillService } from './queue-fill.service';

/** Payload só com ids. `strictObject`: um campo a mais é recusado. */
export const FillQueueJobSchema = z.strictObject({
  agencyId: UuidSchema,
  locationId: UuidSchema,
  queueId: UuidSchema,
});

/**
 * Consumidor da fila BullMQ `queues` (processo worker, FIL-03.1): abre o contexto do tenant do job e
 * preenche os horários que faltam, sob RLS.
 */
@Processor(QUEUES_QUEUE)
export class QueuesProcessor extends WorkerHost {
  private readonly logger = new Logger('QueuesProcessor');

  constructor(private readonly fill: QueueFillService) {
    super();
  }

  process(job: Job<FillQueueJob>): Promise<FillResult> {
    return processInTenant(job, () => {
      if (job.name !== FILL_QUEUE_JOB) {
        return Promise.reject(new Error(`job de fila desconhecido: ${job.name}`));
      }
      const { locationId, queueId } = FillQueueJobSchema.parse(job.data);
      return this.fill.fill(locationId, queueId);
    });
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<FillQueueJob> | undefined, error: Error) {
    this.logger.warn({
      msg: 'queues_job_failed',
      jobId: job?.id,
      locationId: job?.data.locationId,
      error: error.name,
    });
  }

  @OnWorkerEvent('error')
  onError(error: Error) {
    this.logger.warn(`worker das filas: ${error.message}`);
  }
}
