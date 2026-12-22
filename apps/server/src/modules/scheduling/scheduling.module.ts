import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ALERTS_QUEUE } from '../alerts/alerts-queue';
import { SOCIAL_AUTH_QUEUE, SocialAuthQueue } from '../connections/social-auth-queue';
import { MEDIA_QUEUE, MediaQueue } from '../media/media-queue';
import { HISTORY_QUEUE } from '../history/history-queue';
import { METRICS_QUEUE } from '../metrics/metrics-queue';
import { NOTIFICATIONS_QUEUE, NotificationsQueue } from '../notifications/notifications-queue';
import { PostsDispatchModule } from '../posts/posts-dispatch.module';
import { SERIES_QUEUE } from '../posts/series-queue';
import { QUEUES_QUEUE } from '../queues/queue-jobs';
import { REPORTS_QUEUE } from '../reports/reports-queue';
import { AlertsSweepService } from './alerts-sweep';
import { AssetCleanupService } from './asset-cleanup.service';
import { ConnectionsSweepsService } from './connections-sweeps';
import { Dispatcher } from './dispatcher';
import { MetricsSweepService } from './metrics-sweep';
import { NotificationsCleanupSweepService } from './notifications-cleanup-sweep';
import { ReportsSweepService } from './reports-sweep';
import { SchedulerService } from './scheduler.service';
import { QueuesSweepService } from './queues-sweep';
import { SeriesSweepService } from './series-sweep';

/**
 * O que só o processo scheduler faz: trava, heartbeat, a limpeza diária, as varreduras das
 * conexões, o dispatcher dos posts (spec 02, Regra 5), a varredura das métricas (spec 04), a
 * extensão das séries (spec 06), o preenchimento das filas evergreen (spec 11), o envio mensal dos relatórios (spec 07), a limpeza das
 * notificações (spec 09) e os alertas (spec 13).
 */
@Module({
  imports: [
    BullModule.registerQueue(
      { name: MEDIA_QUEUE },
      { name: SOCIAL_AUTH_QUEUE },
      { name: METRICS_QUEUE },
      { name: HISTORY_QUEUE },
      { name: SERIES_QUEUE },
      { name: QUEUES_QUEUE },
      { name: REPORTS_QUEUE },
      { name: NOTIFICATIONS_QUEUE },
      { name: ALERTS_QUEUE },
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
    QueuesSweepService,
    ReportsSweepService,
    AlertsSweepService,
    NotificationsQueue,
    NotificationsCleanupSweepService,
    SchedulerService,
  ],
})
export class SchedulingModule {}
