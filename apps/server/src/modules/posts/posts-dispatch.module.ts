import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { DispatchService } from './dispatch.service';
import { PUBLISH_QUEUES, PublishQueue } from './publish-queue';

/**
 * As filas `publish-<rede>` e os passos do despacho que gravam (Regra 5). Usado pelos três
 * processos: a api (`kick`), o scheduler (ciclo de 5 s) e o worker (o próprio publish).
 */
@Module({
  imports: [BullModule.registerQueue(...PUBLISH_QUEUES.map((name) => ({ name })))],
  providers: [PublishQueue, DispatchService, AuditService],
  exports: [PublishQueue, DispatchService],
})
export class PostsDispatchModule {}
