import { type McpAuthDecisionResponse, type McpAuthRequestView, z } from '@crmsociais/shared';
import { Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { McpOAuthService } from './mcp-oauth.service';

/** Id do pedido: 32 bytes aleatórios em base64url (`newMcpRequestId`). */
const requestId = new ZodValidationPipe(z.string().regex(/^[A-Za-z0-9_-]{43}$/));

/**
 * Tela de consentimento do conector (MCP-01.3, seção 3.6), com a sessão do CRM. Ver o pedido
 * vale para qualquer pessoa logada (MEMBER recebe `canAuthorize: false`); decidir, só para
 * OWNER e ADMIN (o papel é relido do banco).
 */
@ApiTags('mcp')
@ApiBearerAuth()
@Controller('mcp/requests')
export class McpRequestsController {
  constructor(private readonly oauth: McpOAuthService) {}

  @Get(':id')
  @ApiOperation({ summary: 'Dados do pedido de conexão do Claude (tela de consentimento)' })
  view(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('id', requestId) id: string,
  ): Promise<McpAuthRequestView> {
    return this.oauth.view(auth, id);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Autorizar o Claude (devolve o endereço de retorno com o código)' })
  approve(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('id', requestId) id: string,
  ): Promise<McpAuthDecisionResponse> {
    return this.oauth.approve(auth, id);
  }

  @Post(':id/deny')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancelar a conexão (devolve o endereço de retorno com access_denied)' })
  deny(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('id', requestId) id: string,
  ): Promise<McpAuthDecisionResponse> {
    return this.oauth.deny(auth, id);
  }
}
