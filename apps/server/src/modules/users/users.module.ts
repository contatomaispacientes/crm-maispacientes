import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { InvitesController } from './invites.controller';
import { InvitesService } from './invites.service';
import { MAIL_QUEUE, MailQueue } from './mail-queue';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

@Module({
  imports: [BullModule.registerQueue({ name: MAIL_QUEUE })],
  controllers: [UsersController, InvitesController],
  providers: [UsersService, InvitesService, MailQueue],
})
export class UsersModule {}
