import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { McpAuthModule } from '../mcp-auth/mcp-auth.module';
import { McpIdentityGuard } from './mcp-identity.guard';

/**
 * Identificação do conector MCP (spec 14). Importar DEPOIS do `IdentityModule` e ANTES do
 * `ThrottlingModule`: o guard global daqui roda entre os dois. O token é conferido pelo
 * `McpTokenService` do `McpAuthModule` (seção 3.3).
 */
@Module({
  imports: [McpAuthModule],
  providers: [{ provide: APP_GUARD, useClass: McpIdentityGuard }],
})
export class McpIdentityModule {}
