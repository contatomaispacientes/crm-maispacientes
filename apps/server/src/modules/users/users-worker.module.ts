import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { MailModule } from '../../integrations/mail/mail.module';
import { ConnectionNoticeMailer } from '../connections/connection-notice.mailer';
import { InviteConnectedMailer } from '../connections/invite-connected.mailer';
import { PostFailedMailer } from '../posts/post-failed-mail';
import { MAIL_QUEUE } from './mail-queue';
import { MailProcessor } from './mail.processor';
import { RecipientsService } from './recipients.service';

/**
 * O que o processo worker faz pelos usuários: e-mails de convite, avisos de conta (CON-06),
 * contas do convite (CON-10.7) e falhas de publicação (AGE-08.6).
 */
@Module({
  imports: [MailModule, BullModule.registerQueue({ name: MAIL_QUEUE })],
  providers: [
    MailProcessor,
    RecipientsService,
    ConnectionNoticeMailer,
    InviteConnectedMailer,
    PostFailedMailer,
  ],
})
export class UsersWorkerModule {}
