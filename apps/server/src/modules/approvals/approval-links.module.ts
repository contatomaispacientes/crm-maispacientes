import { Module } from '@nestjs/common';
import { ApprovalLinksController } from './approval-links.controller';
import { ApprovalLinksService } from './approval-links.service';
import { ApprovalsModule } from './approvals.module';
import { PublicApprovalLinksController } from './public-approval-links.controller';

/** Link de aprovação do cliente (spec 08, seção 3.5); as decisões passam pelo `ApprovalService`. */
@Module({
  imports: [ApprovalsModule],
  controllers: [ApprovalLinksController, PublicApprovalLinksController],
  providers: [ApprovalLinksService],
})
export class ApprovalLinksModule {}
