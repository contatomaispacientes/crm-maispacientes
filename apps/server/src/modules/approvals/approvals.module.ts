import { Module } from '@nestjs/common';
import { ApprovalService } from './approval.service';

/**
 * PROVISÓRIO (spec 08, tarefa 4): no merge, fica o `approvals.module.ts` da tarefa 3, que precisa
 * exportar o `ApprovalService` para o `ApprovalLinksModule`.
 */
@Module({
  providers: [ApprovalService],
  exports: [ApprovalService],
})
export class ApprovalsModule {}
