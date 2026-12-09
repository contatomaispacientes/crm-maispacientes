import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { SOCIAL_AUTH_QUEUE, SocialAuthQueue } from '../connections/social-auth-queue';
import { MEDIA_QUEUE, MediaQueue } from '../media/media-queue';
import { AssetCleanupService } from './asset-cleanup.service';
import { ConnectionsSweepsService } from './connections-sweeps';
import { SchedulerService } from './scheduler.service';

/** O que só o processo scheduler faz: trava, heartbeat, a limpeza diária e as varreduras das conexões. */
@Module({
  imports: [BullModule.registerQueue({ name: MEDIA_QUEUE }, { name: SOCIAL_AUTH_QUEUE })],
  providers: [MediaQueue, SocialAuthQueue, AssetCleanupService, ConnectionsSweepsService, SchedulerService],
})
export class SchedulingModule {}
