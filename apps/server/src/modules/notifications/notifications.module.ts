import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { RecipientsService } from '../users/recipients.service';
import { NOTIFICATIONS_QUEUE, NotificationsQueue } from './notifications-queue';
import { NotificationsService } from './notifications.service';

/**
 * Núcleo das notificações (spec 09, 3.4), importável pela api e pelo worker: `notify`,
 * `emailEnabled` e os destinatários (`RecipientsService`).
 */
@Module({
  imports: [BullModule.registerQueue({ name: NOTIFICATIONS_QUEUE })],
  providers: [NotificationsService, NotificationsQueue, RecipientsService],
  exports: [NotificationsService, NotificationsQueue, RecipientsService],
})
export class NotificationsModule {}
