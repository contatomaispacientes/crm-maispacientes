import { Module } from '@nestjs/common';
import { MyNotificationsController } from './my-notifications.controller';
import { MyNotificationsService } from './my-notifications.service';
import { NotificationsModule } from './notifications.module';

/** Processo api: sino e preferências em `/me` (spec 09, 3.4). */
@Module({
  imports: [NotificationsModule],
  controllers: [MyNotificationsController],
  providers: [MyNotificationsService],
})
export class MyNotificationsModule {}
