import {
  type ApprovalDecisionInput,
  ApprovalDecisionBody,
  ApprovalInspectBody,
  type ApprovalInspectInput,
  type ApprovalInspectResponse,
  type ApprovalPostView,
} from '@crmsociais/shared';
import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/auth/public.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { ApprovalLinksService } from './approval-links.service';

/**
 * Página pública do cliente (APR-03.4–03.7, APR-03.9). O token vai no corpo, nunca na URL: não
 * fica em log de acesso nem no `Referer`. Limite `approval_public` por IP + token (APR-06.3).
 */
@ApiTags('approval-links (público)')
@Controller('approval-links')
export class PublicApprovalLinksController {
  constructor(private readonly links: ApprovalLinksService) {}

  @Public()
  @RateLimit('approval_public')
  @Post('inspect')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Abrir o link: posts do período com a prévia e o progresso' })
  inspect(
    @Body(new ZodValidationPipe(ApprovalInspectBody)) body: ApprovalInspectInput,
  ): Promise<ApprovalInspectResponse> {
    return this.links.inspect(body.token);
  }

  @Public()
  @RateLimit('approval_public')
  @Post('decisions')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Aprovar ou pedir ajuste num post do período' })
  decide(
    @Body(new ZodValidationPipe(ApprovalDecisionBody)) body: ApprovalDecisionInput,
  ): Promise<ApprovalPostView> {
    return this.links.decide(body);
  }
}
