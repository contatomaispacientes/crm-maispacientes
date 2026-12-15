import {
  type ApprovalLinkCreateInput,
  ApprovalLinkCreateBody,
  type ApprovalLinkCreateResponse,
  type ApprovalLinkList,
  ApprovalLinkListQuery,
  type ApprovalLinkListQueryInput,
  type ApprovalLinkSummary,
  UuidSchema,
} from '@crmsociais/shared';
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { ApprovalLinksService } from './approval-links.service';

const uuid = new ZodValidationPipe(UuidSchema);

/** Links de aprovação da sub-conta (APR-03.1, APR-03.2, APR-03.8; permissões de APR-06.1). */
@ApiTags('approval-links')
@ApiBearerAuth()
@Controller('locations/:locationId/approval-links')
export class ApprovalLinksController {
  constructor(private readonly links: ApprovalLinksService) {}

  @Requires('POSTS_VIEW')
  @RateLimit('posts_write')
  @Get()
  @ApiOperation({ summary: 'Links de aprovação da sub-conta, com situação e contagens' })
  list(
    @Param('locationId', uuid) locationId: string,
    @Query(new ZodValidationPipe(ApprovalLinkListQuery)) query: ApprovalLinkListQueryInput,
  ): Promise<ApprovalLinkList> {
    return this.links.list(locationId, query);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Criar link de aprovação: a URL só aparece nesta resposta' })
  create(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Body(new ZodValidationPipe(ApprovalLinkCreateBody)) body: ApprovalLinkCreateInput,
  ): Promise<ApprovalLinkCreateResponse> {
    return this.links.create(locationId, auth.sub, body);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Post(':linkId/revoke')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revogar o link na hora (idempotente)' })
  revoke(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Param('linkId', uuid) linkId: string,
  ): Promise<ApprovalLinkSummary> {
    return this.links.revoke(locationId, auth.sub, linkId);
  }
}
