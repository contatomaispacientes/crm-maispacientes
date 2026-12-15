import { UuidSchema } from '@crmsociais/shared';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { z } from 'zod';
import { processInTenant } from '../../common/tenant/tenant-jobs';
import { NotificationEmailMailer } from './notification-email';
import { NotificationsCleanupService } from './notifications-cleanup';
import {
  NOTIFICATION_EMAIL_JOB,
  NOTIFICATIONS_CLEANUP_JOB,
  NOTIFICATIONS_QUEUE,
  type NotificationsJob,
} from './notifications-queue';

/** Payloads só com ids. `strictObject`: um campo a mais (um e-mail) é recusado. */
const EmailJobSchema = z.strictObject({
  agencyId: UuidSchema,
  locationId: UuidSchema,
  notificationId: UuidSchema,
});
const CleanupJobSchema = z.strictObject({ agencyId: UuidSchema, locationId: z.null() });

/** Consumidor da fila `notifications` (processo worker): e-mail de um evento e limpeza de 90 dias. */
@Processor(NOTIFICATIONS_QUEUE)
export class NotificationsProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationsProcessor.name);

  constructor(
    private readonly mailer: NotificationEmailMailer,
    private readonly cleanup: NotificationsCleanupService,
  ) {
    super();
  }

  process(job: Job<NotificationsJob>): Promise<unknown> {
    return processInTenant(job, async () => {
      if (job.name === NOTIFICATION_EMAIL_JOB) {
        return { sent: await this.mailer.send(EmailJobSchema.parse(job.data)) };
      }
      if (job.name === NOTIFICATIONS_CLEANUP_JOB) {
        CleanupJobSchema.parse(job.data);
        const deleted = await this.cleanup.purge();
        this.logger.log({ msg: 'notifications_cleanup', agencyId: job.data.agencyId, deleted });
        return { deleted };
      }
      throw new Error(`job de notificação desconhecido: ${job.name}`);
    });
  }

  /** Só ids: o erro do SMTP não carrega o endereço (`MailDeliveryError`), e o payload só tem ids. */
  @OnWorkerEvent('failed')
  onFailed(job: Job<NotificationsJob> | undefined, error: Error) {
    this.logger.warn({
      msg: 'notification_job_failed',
      jobId: job?.id,
      name: job?.name,
      attemptsMade: job?.attemptsMade,
      error: error.name,
    });
  }

  @OnWorkerEvent('error')
  onError(error: Error) {
    this.logger.warn(`worker de notificações: ${error.message}`);
  }
}
