import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { PostsDispatchModule } from '../posts/posts-dispatch.module';
import { PostsWorkerModule } from '../posts/posts-worker.module';
import { QueueFillService } from './queue-fill.service';
import { QUEUES_QUEUE } from './queue-jobs';
import { QueuesProcessor } from './queues.processor';

/**
 * A fila BullMQ `queues` no processo worker (spec 11, seção 3.4): preenche os horários pelo mesmo
 * `PostsService` da api; o despacho imediato usa o mesmo `kick`, no contexto do tenant do job.
 */
@Module({
  imports: [PostsWorkerModule, PostsDispatchModule, BullModule.registerQueue({ name: QUEUES_QUEUE })],
  // O worker não carrega o `AuditModule` global: cada módulo do worker provê o próprio `AuditService`.
  providers: [QueueFillService, QueuesProcessor, AuditService],
})
export class QueuesWorkerModule {}
