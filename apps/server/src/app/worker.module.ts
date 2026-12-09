import { Module } from '@nestjs/common';
import { SocialAuthWorkerModule } from '../modules/connections/social-auth-worker.module';
import { MediaWorkerModule } from '../modules/media/media-worker.module';
import { UsersWorkerModule } from '../modules/users/users-worker.module';
import { CoreModule } from './core.module';

/** Processo `worker` (ADR-005): consumidores BullMQ (e-mail e mídia). */
@Module({
  imports: [CoreModule, UsersWorkerModule, MediaWorkerModule, SocialAuthWorkerModule],
})
export class WorkerModule {}
