import { UuidSchema } from '@crmsociais/shared';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { z } from 'zod';
import { processInTenant } from '../../common/tenant/tenant-jobs';
import { ALERTS_CHECK_JOB, ALERTS_QUEUE, type AlertsCheckJob } from './alerts-queue';
import { type AlertsOutcome, AlertsService } from './alerts.service';

/** Payload só com ids e o dia local. `strictObject`: um campo a mais é recusado. */
export const AlertsCheckJobSchema = z.strictObject({
  agencyId: UuidSchema,
  locationId: UuidSchema,
  localDate: z.iso.date(),
});

/** Consumidor da fila `alerts` (processo worker, MTA-03.1 a 03.4), no contexto do tenant do job. */
@Processor(ALERTS_QUEUE)
export class AlertsProcessor extends WorkerHost {
  private readonly logger = new Logger('AlertsProcessor');

  constructor(private readonly alerts: AlertsService) {
    super();
  }

  process(job: Job<AlertsCheckJob>): Promise<AlertsOutcome> {
    return processInTenant(job, () => {
      if (job.name !== ALERTS_CHECK_JOB) {
        return Promise.reject(new Error(`job de alertas desconhecido: ${job.name}`));
      }
      return this.alerts.check(AlertsCheckJobSchema.parse(job.data));
    });
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<AlertsCheckJob> | undefined, error: Error) {
    this.logger.warn({
      msg: 'alerts_job_failed',
      jobId: job?.id,
      locationId: job?.data.locationId,
      attemptsMade: job?.attemptsMade,
      error: error.name,
    });
  }

  @OnWorkerEvent('error')
  onError(error: Error) {
    this.logger.warn(`worker de alertas: ${error.message}`);
  }
}
