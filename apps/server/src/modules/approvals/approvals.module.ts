import { Module } from '@nestjs/common';
import { PostsModule } from '../posts/posts.module';
import { TenancyModule } from '../tenancy/tenancy.module';
import { ApprovalService } from './approval.service';
import { ApprovalsController } from './approvals.controller';

/**
 * Aprovação (spec 08): a máquina de estados, as rotas da equipe e a liberação dos destinos retidos.
 * O `ApprovalService` é exportado para o link do cliente (tarefa 4). A trava do envio fica no worker
 * (`PublishService`), sem depender deste módulo.
 */
@Module({
  imports: [PostsModule, TenancyModule],
  controllers: [ApprovalsController],
  providers: [ApprovalService],
  exports: [ApprovalService],
})
export class ApprovalsModule {}
