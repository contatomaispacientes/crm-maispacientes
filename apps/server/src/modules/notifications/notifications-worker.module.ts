import { Module } from '@nestjs/common';
import { MailModule } from '../../integrations/mail/mail.module';
import { NotificationEmailMailer } from './notification-email';
import { NotificationsCleanupService } from './notifications-cleanup';
import { NotificationsModule } from './notifications.module';
import { NotificationsProcessor } from './notifications.processor';

/** Processo worker: consome a fila `notifications` (e-mail de um evento e limpeza de 90 dias). */
@Module({
  imports: [MailModule, NotificationsModule],
  providers: [NotificationsProcessor, NotificationEmailMailer, NotificationsCleanupService],
})
export class NotificationsWorkerModule {}
