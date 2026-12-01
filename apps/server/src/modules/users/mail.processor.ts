import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { processInTenant } from '../../common/tenant/tenant-jobs';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { MailAdapter } from '../../integrations/mail/mail.adapter';
import { inviteEmail, inviteLink } from './invite-email';
import { INVITE_EMAIL_JOB, type InviteEmailJob, MAIL_QUEUE } from './mail-queue';

/** Consumidor da fila `mail` (processo worker). */
@Processor(MAIL_QUEUE)
export class MailProcessor extends WorkerHost {
  private readonly logger = new Logger(MailProcessor.name);

  constructor(
    private readonly mail: MailAdapter,
    @Inject(ENV) private readonly env: Env,
  ) {
    super();
  }

  process(job: Job<InviteEmailJob>): Promise<void> {
    return processInTenant(job, async () => {
      if (job.name !== INVITE_EMAIL_JOB) throw new Error(`job de e-mail desconhecido: ${job.name}`);
      const { to, name, token } = job.data;
      await this.mail.send(inviteEmail({ to, name, link: inviteLink(this.env.APP_URL, token) }));
    });
  }

  /** Só o id do job: o payload tem e-mail e token, que não vão para o log. */
  @OnWorkerEvent('failed')
  onFailed(job: Job<InviteEmailJob> | undefined, error: Error) {
    this.logger.warn({
      msg: 'mail_job_failed',
      jobId: job?.id,
      attemptsMade: job?.attemptsMade,
      error: error.message,
    });
  }

  @OnWorkerEvent('error')
  onError(error: Error) {
    this.logger.warn(`worker de e-mail: ${error.message}`);
  }
}
