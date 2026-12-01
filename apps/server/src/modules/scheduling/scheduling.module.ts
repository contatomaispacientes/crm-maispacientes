import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { MEDIA_QUEUE, MediaQueue } from '../media/media-queue';
import { AssetCleanupService } from './asset-cleanup.service';
import { SchedulerService } from './scheduler.service';

/** O que só o processo scheduler faz: trava, heartbeat e a limpeza diária. */
@Module({
  imports: [BullModule.registerQueue({ name: MEDIA_QUEUE })],
  providers: [MediaQueue, AssetCleanupService, SchedulerService],
})
export class SchedulingModule {}
