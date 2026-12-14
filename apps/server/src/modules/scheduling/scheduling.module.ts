import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { SOCIAL_AUTH_QUEUE, SocialAuthQueue } from '../connections/social-auth-queue';
import { MEDIA_QUEUE, MediaQueue } from '../media/media-queue';
import { METRICS_QUEUE } from '../metrics/metrics-queue';
import { PostsDispatchModule } from '../posts/posts-dispatch.module';
import { AssetCleanupService } from './asset-cleanup.service';
import { ConnectionsSweepsService } from './connections-sweeps';
import { Dispatcher } from './dispatcher';
import { MetricsSweepService } from './metrics-sweep';
import { SchedulerService } from './scheduler.service';

/**
 * O que só o processo scheduler faz: trava, heartbeat, a limpeza diária, as varreduras das
 * conexões, o dispatcher dos posts (spec 02, Regra 5) e a varredura das métricas (spec 04).
 */
@Module({
  imports: [
    BullModule.registerQueue({ name: MEDIA_QUEUE }, { name: SOCIAL_AUTH_QUEUE }, { name: METRICS_QUEUE }),
    PostsDispatchModule,
  ],
  providers: [
    MediaQueue,
    SocialAuthQueue,
    AssetCleanupService,
    ConnectionsSweepsService,
    Dispatcher,
    MetricsSweepService,
    SchedulerService,
  ],
})
export class SchedulingModule {}
