import {
  MCP_OAUTH_ERROR_MESSAGES,
  type McpClientRegistrationResponse,
  type McpOAuthError,
  type McpTokenResponse,
} from '@crmsociais/shared';
import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query, Res, UseFilters } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../../common/auth/public.decorator';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { McpOAuthExceptionFilter } from './mcp-auth.errors';
import { MCP_OAUTH_BASE } from './mcp-oauth-urls';
import { McpOAuthService } from './mcp-oauth.service';

const noStore = (res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
};

/** Página do `authorize` quando o retorno não pode ser usado (cliente ou endereço desconhecidos). */
function errorPage(error: McpOAuthError): string {
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Não foi possível conectar o Claude</title>
<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#1f2937}h1{font-size:1.25rem}</style>
</head><body><h1>Não foi possível conectar o Claude</h1><p>${MCP_OAUTH_ERROR_MESSAGES[error]}</p>
<p>Volte ao Claude e adicione o conector de novo.</p></body></html>`;
}

/**
 * Servidor de autorização do conector (seção 3.3): rotas públicas fora de `/api/v1`, com erros
 * no formato do OAuth. Os corpos são lidos crus e validados no service (ADR-030: o RFC 7591
 * manda ignorar metadados desconhecidos).
 */
@ApiTags('mcp-oauth')
@Controller(MCP_OAUTH_BASE)
@UseFilters(McpOAuthExceptionFilter)
export class McpOAuthController {
  constructor(private readonly oauth: McpOAuthService) {}

  @Public()
  @RateLimit('mcp_register')
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Registro dinâmico de cliente (RFC 7591)' })
  register(
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<McpClientRegistrationResponse> {
    noStore(res);
    return this.oauth.register(body);
  }

  @Public()
  @RateLimit('mcp_authorize')
  @Get('authorize')
  @ApiOperation({ summary: 'Pedido de autorização (leva à tela de consentimento do CRM)' })
  async authorize(@Query() query: Record<string, unknown>, @Res() res: Response): Promise<void> {
    const outcome = await this.oauth.authorize(query);
    noStore(res);
    if (outcome.kind === 'page') {
      res.status(HttpStatus.BAD_REQUEST).type('html').send(errorPage(outcome.error));
      return;
    }
    res.redirect(HttpStatus.FOUND, outcome.url);
  }

  @Public()
  @RateLimit('mcp_token')
  @Post('token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Troca do código e renovação (form-urlencoded)' })
  token(@Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<McpTokenResponse> {
    noStore(res);
    return this.oauth.token(body);
  }

  @Public()
  @RateLimit('mcp_token')
  @Post('revoke')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revogação de token (RFC 7009)' })
  async revoke(@Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<void> {
    noStore(res);
    await this.oauth.revoke(body);
  }
}
