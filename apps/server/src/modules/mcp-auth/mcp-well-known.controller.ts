import { Controller, Get, Inject } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/auth/public.decorator';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { authorizationServerMetadata, protectedResourceMetadata } from './mcp-oauth-urls';

/**
 * Metadados OAuth (MCP-01.1): RFC 9728 do recurso `/api/mcp` e RFC 8414 do servidor de
 * autorização. Fora de `/api/v1`, com URLs absolutas a partir de `APP_URL`. As formas sem o
 * caminho atendem clientes que só procuram na raiz.
 */
@ApiTags('mcp-oauth')
@Controller('.well-known')
export class McpWellKnownController {
  constructor(@Inject(ENV) private readonly env: Env) {}

  @Public()
  @Get('oauth-protected-resource/api/mcp')
  @ApiOperation({ summary: 'Metadados do recurso protegido do conector (RFC 9728)' })
  protectedResource() {
    return protectedResourceMetadata(this.env.APP_URL);
  }

  @Public()
  @Get('oauth-protected-resource')
  @ApiOperation({ summary: 'Metadados do recurso protegido, na raiz (RFC 9728)' })
  protectedResourceRoot() {
    return protectedResourceMetadata(this.env.APP_URL);
  }

  @Public()
  @Get('oauth-authorization-server/api/mcp-oauth')
  @ApiOperation({ summary: 'Metadados do servidor de autorização (RFC 8414)' })
  authorizationServer() {
    return authorizationServerMetadata(this.env.APP_URL);
  }

  @Public()
  @Get('oauth-authorization-server')
  @ApiOperation({ summary: 'Metadados do servidor de autorização, na raiz (RFC 8414)' })
  authorizationServerRoot() {
    return authorizationServerMetadata(this.env.APP_URL);
  }
}
