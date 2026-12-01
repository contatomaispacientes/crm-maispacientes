import { Module } from '@nestjs/common';
import { MediaWorkerModule } from '../modules/media/media-worker.module';
import { UsersWorkerModule } from '../modules/users/users-worker.module';
import { CoreModule } from './core.module';

/** Processo `worker` (ADR-005): consumidores BullMQ (e-mail e mídia). */
@Module({
  imports: [CoreModule, UsersWorkerModule, MediaWorkerModule],
})
export class WorkerModule {}
