import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ClientDecisionsDigestQueue } from '../notifications/client-decisions-digest';
import { NotificationsModule } from '../notifications/notifications.module';
import { PostsModule } from '../posts/posts.module';
import { TenancyModule } from '../tenancy/tenancy.module';
import { MAIL_QUEUE } from '../users/mail-queue';
import { RecipientsService } from '../users/recipients.service';
import { ApprovalNotifier } from './approval-notifier';
import { ApprovalService } from './approval.service';
import { ApprovalsController } from './approvals.controller';

/**
 * Aprovação (spec 08): a máquina de estados, as rotas da equipe e a liberação dos destinos retidos.
 * O `ApprovalService` é exportado para o link do cliente (tarefa 4). A trava do envio fica no worker
 * (`PublishService`), sem depender deste módulo.
 */
@Module({
  imports: [PostsModule, TenancyModule, NotificationsModule, BullModule.registerQueue({ name: MAIL_QUEUE })],
  controllers: [ApprovalsController],
  // Spec 09: as notificações de cada passo, depois do commit (NOT-02.1–02.3).
  providers: [ApprovalService, ApprovalNotifier, RecipientsService, ClientDecisionsDigestQueue],
  exports: [ApprovalService],
})
export class ApprovalsModule {}
