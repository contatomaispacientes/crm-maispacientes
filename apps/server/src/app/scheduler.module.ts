import { Module } from '@nestjs/common';
import { CoreModule } from './core.module';

/** Processo `scheduler` (ADR-005): instância única; heartbeat e limpeza entram na tarefa 15. */
@Module({
  imports: [CoreModule],
})
export class SchedulerModule {}
