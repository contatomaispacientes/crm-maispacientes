import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { SOCIAL_AUTH_QUEUE, SocialAuthQueue } from '../connections/social-auth-queue';
import { MEDIA_QUEUE, MediaQueue } from '../media/media-queue';
import { METRICS_QUEUE } from '../metrics/metrics-queue';
import { PostsDispatchModule } from '../posts/posts-dispatch.module';
import { SERIES_QUEUE } from '../posts/series-queue';
import { REPORTS_QUEUE } from '../reports/reports-queue';
import { AssetCleanupService } from './asset-cleanup.service';
import { ConnectionsSweepsService } from './connections-sweeps';
import { Dispatcher } from './dispatcher';
import { MetricsSweepService } from './metrics-sweep';
import { ReportsSweepService } from './reports-sweep';
import { SchedulerService } from './scheduler.service';
import { SeriesSweepService } from './series-sweep';

/**
 * O que só o processo scheduler faz: trava, heartbeat, a limpeza diária, as varreduras das
 * conexões, o dispatcher dos posts (spec 02, Regra 5), a varredura das métricas (spec 04), a
 * extensão das séries (spec 06) e o envio mensal dos relatórios (spec 07).
 */
@Module({
  imports: [
    BullModule.registerQueue(
      { name: MEDIA_QUEUE },
      { name: SOCIAL_AUTH_QUEUE },
      { name: METRICS_QUEUE },
      { name: SERIES_QUEUE },
      { name: REPORTS_QUEUE },
    ),
    PostsDispatchModule,
  ],
  providers: [
    MediaQueue,
    SocialAuthQueue,
    AssetCleanupService,
    ConnectionsSweepsService,
    Dispatcher,
    MetricsSweepService,
    SeriesSweepService,
    ReportsSweepService,
    SchedulerService,
  ],
})
export class SchedulingModule {}
