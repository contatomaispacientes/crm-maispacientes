import { Module } from '@nestjs/common';
import { SchedulingModule } from '../modules/scheduling/scheduling.module';
import { CoreModule } from './core.module';

/** Processo `scheduler` (ADR-005): instância única; heartbeat e limpeza diária. */
@Module({
  imports: [CoreModule, SchedulingModule],
})
export class SchedulerModule {}
