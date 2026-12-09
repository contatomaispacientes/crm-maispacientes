import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { StorageModule } from '../../integrations/storage/storage.module';
import { SOCIAL_AUTH_QUEUE } from './social-auth-queue';
import { SocialAuthProcessor } from './social-auth.processor';

/** O que o processo worker faz pelas conexões: copiar fotos de contas (as demais filas vêm nas tarefas 10 e 11). */
@Module({
  imports: [StorageModule, BullModule.registerQueue({ name: SOCIAL_AUTH_QUEUE })],
  providers: [SocialAuthProcessor],
})
export class SocialAuthWorkerModule {}
