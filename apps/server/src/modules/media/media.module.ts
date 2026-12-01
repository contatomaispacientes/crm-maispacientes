import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { StorageModule } from '../../integrations/storage/storage.module';
import { AssetsController } from './assets.controller';
import { AssetsService } from './assets.service';
import { MEDIA_QUEUE, MediaQueue } from './media-queue';

@Module({
  imports: [StorageModule, BullModule.registerQueue({ name: MEDIA_QUEUE })],
  controllers: [AssetsController],
  providers: [AssetsService, MediaQueue],
})
export class MediaModule {}
