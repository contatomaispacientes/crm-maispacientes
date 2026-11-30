import { Module } from '@nestjs/common';
import { CoreModule } from './core.module';

/** Processo `worker` (ADR-005): consumidores BullMQ (e-mail na tarefa 12, mídia na 14). */
@Module({
  imports: [CoreModule],
})
export class WorkerModule {}
