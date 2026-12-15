import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { MailModule } from '../../integrations/mail/mail.module';
import { ConnectionNoticeMailer } from '../connections/connection-notice.mailer';
import { InviteConnectedMailer } from '../connections/invite-connected.mailer';
import { ClientDecisionsDigestMailer } from '../notifications/client-decisions-digest';
import { NotificationsModule } from '../notifications/notifications.module';
import { PostFailedMailer } from '../posts/post-failed-mail';
import { MAIL_QUEUE } from './mail-queue';
import { MailProcessor } from './mail.processor';
import { RecipientsService } from './recipients.service';

/**
 * O que o processo worker faz pelos usuários: e-mails de convite, avisos de conta (CON-06),
 * contas do convite (CON-10.7), falhas de publicação (AGE-08.6) e o resumo das decisões do cliente
 * (spec 09, NOT-02.3).
 */
@Module({
  imports: [MailModule, NotificationsModule, BullModule.registerQueue({ name: MAIL_QUEUE })],
  providers: [
    MailProcessor,
    RecipientsService,
    ConnectionNoticeMailer,
    InviteConnectedMailer,
    PostFailedMailer,
    ClientDecisionsDigestMailer,
  ],
})
export class UsersWorkerModule {}
