import { Module } from '@nestjs/common';
import { NotificationsService } from './notifications.service';

/** STUB da tarefa 4 (spec 09): trocado no merge pelo módulo da tarefa 3. */
@Module({
  providers: [NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
