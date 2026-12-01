import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { MailModule } from '../../integrations/mail/mail.module';
import { MAIL_QUEUE } from './mail-queue';
import { MailProcessor } from './mail.processor';

/** O que o processo worker faz pelos usuários: enviar os e-mails de convite. */
@Module({
  imports: [MailModule, BullModule.registerQueue({ name: MAIL_QUEUE })],
  providers: [MailProcessor],
})
export class UsersWorkerModule {}
