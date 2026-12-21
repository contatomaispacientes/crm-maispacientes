import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { McpIdentityGuard } from './mcp-identity.guard';
import { DbMcpTokenVerifier, MCP_TOKEN_VERIFIER } from './mcp-token-verifier';

/**
 * Identificação do conector MCP (spec 14). Importar DEPOIS do `IdentityModule` e ANTES do
 * `ThrottlingModule`: o guard global daqui roda entre os dois.
 *
 * O verificador é provisório (`DbMcpTokenVerifier`); com o `McpAuthModule` da tarefa 3, trocar por
 * `{ provide: MCP_TOKEN_VERIFIER, useExisting: McpTokenService }` importando o `McpAuthModule`.
 */
@Module({
  providers: [
    { provide: MCP_TOKEN_VERIFIER, useClass: DbMcpTokenVerifier },
    { provide: APP_GUARD, useClass: McpIdentityGuard },
  ],
  exports: [MCP_TOKEN_VERIFIER],
})
export class McpIdentityModule {}
