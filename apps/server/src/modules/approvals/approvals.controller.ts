import {
  ApprovalActionBody,
  type ApprovalActionInput,
  type ApprovalEvent,
  type ApprovalMode,
  ApprovalModeBody,
  type ApprovalModeInput,
  type PostDetail,
  UuidSchema,
} from '@crmsociais/shared';
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { PostsService } from '../posts/posts.service';
import { ApprovalService } from './approval.service';

const uuid = new ZodValidationPipe(UuidSchema);

/**
 * Aprovação interna (spec 08, seção 3.4; APR-01, APR-02, APR-06). A rota de ação exige o mínimo
 * (`POSTS_EDIT`); o service sobe para `POSTS_PUBLISH` nas ações de quem publica (APR-06.1).
 */
@ApiTags('approvals')
@ApiBearerAuth()
@Controller('locations/:locationId')
export class ApprovalsController {
  constructor(
    private readonly approvals: ApprovalService,
    private readonly posts: PostsService,
  ) {}

  @Requires('POSTS_EDIT')
  @RateLimit('posts_write')
  @Post('posts/:postId/approval')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Enviar para aprovação, aprovar, pedir ajuste ou enviar ao cliente' })
  async act(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Param('postId', uuid) postId: string,
    @Body(new ZodValidationPipe(ApprovalActionBody)) body: ApprovalActionInput,
  ): Promise<PostDetail> {
    await this.approvals.act(locationId, postId, body, { kind: 'USER', userId: auth.sub });
    return this.posts.get(locationId, postId);
  }

  @Requires('POSTS_VIEW')
  @Get('posts/:postId/approval-events')
  @ApiOperation({ summary: 'Histórico de aprovação do post' })
  events(
    @Param('locationId', uuid) locationId: string,
    @Param('postId', uuid) postId: string,
  ): Promise<ApprovalEvent[]> {
    return this.approvals.events(locationId, postId);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Put('approval-mode')
  @ApiOperation({ summary: 'Modo de aprovação da sub-conta' })
  async setMode(
    @Param('locationId', uuid) locationId: string,
    @Body(new ZodValidationPipe(ApprovalModeBody)) body: ApprovalModeInput,
  ): Promise<{ mode: ApprovalMode }> {
    return { mode: await this.approvals.setMode(locationId, body.mode) };
  }
}
