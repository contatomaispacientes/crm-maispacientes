import { SOCIAL_NOTICE_KINDS, UuidSchema } from '@crmsociais/shared';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { processInTenant } from '../../common/tenant/tenant-jobs';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { MailAdapter } from '../../integrations/mail/mail.adapter';
import { ConnectionNoticeMailer } from '../connections/connection-notice.mailer';
import { InviteConnectedMailer } from '../connections/invite-connected.mailer';
import {
  CLIENT_DECISIONS_DIGEST_JOB,
  type ClientDecisionsDigestJob,
  ClientDecisionsDigestMailer,
} from '../notifications/client-decisions-digest';
import { PostFailedMailer } from '../posts/post-failed-mail';
import { inviteEmail, inviteLink } from './invite-email';
import {
  CONNECTION_NOTICE_JOB,
  type ConnectionNoticeJob,
  INVITE_ACCOUNTS_CONNECTED_JOB,
  type InviteAccountsConnectedJob,
  INVITE_EMAIL_JOB,
  type InviteEmailJob,
  MAIL_QUEUE,
  type MailJob,
  POST_FAILED_JOB,
  type PostFailedJob,
} from './mail-queue';

/**
 * Consumidor da fila `mail` (processo worker): convites de usuário, avisos de conta, contas do
 * convite, falhas de publicação e o resumo das decisões do cliente (spec 09).
 */
@Processor(MAIL_QUEUE)
export class MailProcessor extends WorkerHost {
  private readonly logger = new Logger(MailProcessor.name);

  constructor(
    private readonly mail: MailAdapter,
    private readonly connectionNotice: ConnectionNoticeMailer,
    private readonly inviteConnected: InviteConnectedMailer,
    private readonly postFailed: PostFailedMailer,
    private readonly clientDigest: ClientDecisionsDigestMailer,
    @Inject(ENV) private readonly env: Env,
  ) {
    super();
  }

  process(job: Job<MailJob>): Promise<void> {
    return processInTenant(job, async () => {
      if (job.name === INVITE_EMAIL_JOB) {
        const { to, name, token } = job.data as InviteEmailJob;
        await this.mail.send(inviteEmail({ to, name, link: inviteLink(this.env.APP_URL, token) }));
        return;
      }
      if (job.name === CONNECTION_NOTICE_JOB) {
        const data = job.data as ConnectionNoticeJob;
        if (!data.locationId) throw new Error('aviso de conta sem sub-conta');
        UuidSchema.parse(data.accountId);
        if (!SOCIAL_NOTICE_KINDS.includes(data.kind)) throw new Error('marco de aviso desconhecido');
        await this.connectionNotice.send(data);
        return;
      }
      if (job.name === INVITE_ACCOUNTS_CONNECTED_JOB) {
        const data = job.data as InviteAccountsConnectedJob;
        if (!data.locationId) throw new Error('e-mail de convite sem sub-conta');
        UuidSchema.parse(data.inviteId);
        UuidSchema.array().min(1).parse(data.accountIds);
        await this.inviteConnected.send(data);
        return;
      }
      if (job.name === POST_FAILED_JOB) {
        const data = job.data as PostFailedJob;
        if (!data.locationId) throw new Error('e-mail de falha sem sub-conta');
        UuidSchema.parse(data.postId);
        await this.postFailed.send(data);
        return;
      }
      if (job.name === CLIENT_DECISIONS_DIGEST_JOB) {
        const data = job.data as unknown as ClientDecisionsDigestJob;
        if (!data.locationId) throw new Error('resumo do cliente sem sub-conta');
        UuidSchema.parse(data.linkId);
        UuidSchema.parse(data.userId);
        if (!Number.isSafeInteger(data.windowStart)) throw new Error('janela do resumo inválida');
        await this.clientDigest.send(data);
        return;
      }
      throw new Error(`job de e-mail desconhecido: ${job.name}`);
    });
  }

  /** Só o id do job: o payload pode ter e-mail e token, que não vão para o log. */
  @OnWorkerEvent('failed')
  onFailed(job: Job<MailJob> | undefined, error: Error) {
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
