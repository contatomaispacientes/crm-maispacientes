import { Module } from '@nestjs/common';
import { UsersWorkerModule } from '../modules/users/users-worker.module';
import { CoreModule } from './core.module';

/** Processo `worker` (ADR-005): consumidores BullMQ (e-mail; mídia na tarefa 14). */
@Module({
  imports: [CoreModule, UsersWorkerModule],
})
export class WorkerModule {}
