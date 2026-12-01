import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { StorageModule } from '../../integrations/storage/storage.module';
import { MEDIA_QUEUE } from './media-queue';
import { MediaProcessor } from './media.processor';

/** O que o processo worker faz pela mídia: apagar objetos do storage. */
@Module({
  imports: [StorageModule, BullModule.registerQueue({ name: MEDIA_QUEUE })],
  providers: [MediaProcessor],
})
export class MediaWorkerModule {}
