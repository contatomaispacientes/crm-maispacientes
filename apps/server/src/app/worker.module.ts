import { Module } from '@nestjs/common';
import { SocialAuthWorkerModule } from '../modules/connections/social-auth-worker.module';
import { WorkerHeartbeatModule } from '../modules/health/worker-heartbeat.module';
import { MediaWorkerModule } from '../modules/media/media-worker.module';
import { MetricsWorkerModule } from '../modules/metrics/metrics-worker.module';
import { NotificationsWorkerModule } from '../modules/notifications/notifications-worker.module';
import { PostsWorkerModule } from '../modules/posts/posts-worker.module';
import { QueuesWorkerModule } from '../modules/queues/queues-worker.module';
import { ReportsWorkerModule } from '../modules/reports/reports-worker.module';
import { UsersWorkerModule } from '../modules/users/users-worker.module';
import { CoreModule } from './core.module';

/** Processo `worker` (ADR-005): consumidores BullMQ (e-mail, mídia, conexões, publicação e métricas) e heartbeat. */
@Module({
  imports: [
    CoreModule,
    UsersWorkerModule,
    MediaWorkerModule,
    SocialAuthWorkerModule,
    PostsWorkerModule,
    QueuesWorkerModule,
    ReportsWorkerModule,
    MetricsWorkerModule,
    NotificationsWorkerModule,
    WorkerHeartbeatModule,
  ],
})
export class WorkerModule {}
