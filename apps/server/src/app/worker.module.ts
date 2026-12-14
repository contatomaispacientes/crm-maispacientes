import { Module } from '@nestjs/common';
import { SocialAuthWorkerModule } from '../modules/connections/social-auth-worker.module';
import { WorkerHeartbeatModule } from '../modules/health/worker-heartbeat.module';
import { MediaWorkerModule } from '../modules/media/media-worker.module';
import { PostsWorkerModule } from '../modules/posts/posts-worker.module';
import { UsersWorkerModule } from '../modules/users/users-worker.module';
import { CoreModule } from './core.module';

/** Processo `worker` (ADR-005): consumidores BullMQ (e-mail, mídia, conexões e publicação) e heartbeat. */
@Module({
  imports: [
    CoreModule,
    UsersWorkerModule,
    MediaWorkerModule,
    SocialAuthWorkerModule,
    PostsWorkerModule,
    WorkerHeartbeatModule,
  ],
})
export class WorkerModule {}
