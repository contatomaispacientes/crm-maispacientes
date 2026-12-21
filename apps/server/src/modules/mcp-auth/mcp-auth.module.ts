import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { McpAuthorizationsController } from './mcp-authorizations.controller';
import { McpAuthorizationsService } from './mcp-authorizations.service';
import { MCP_AUTH_QUEUE, McpCleanupProcessor } from './mcp-cleanup.processor';
import { McpCleanupService } from './mcp-cleanup.service';
import { McpOAuthController } from './mcp-oauth.controller';
import { McpOAuthService } from './mcp-oauth.service';
import { McpRequestsController } from './mcp-requests.controller';
import { McpTokenService } from './mcp-token.service';
import { McpWellKnownController } from './mcp-well-known.controller';

/**
 * Conector MCP, lado OAuth (spec 14, seções 3.3 e 3.5; ADR-030): metadados, servidor de
 * autorização, consentimento e conexões da agência. Exporta o `McpTokenService`, que o
 * `McpTokenGuard` de modules/mcp usa para conferir o token de acesso.
 */
@Module({
  controllers: [
    McpWellKnownController,
    McpOAuthController,
    McpRequestsController,
    McpAuthorizationsController,
  ],
  providers: [McpOAuthService, McpAuthorizationsService, McpTokenService],
  exports: [McpTokenService],
})
export class McpAuthModule {}

/** Processo worker: limpeza diária dos códigos, tokens e clientes órfãos. */
@Module({
  imports: [BullModule.registerQueue({ name: MCP_AUTH_QUEUE })],
  providers: [McpCleanupService, McpCleanupProcessor],
})
export class McpAuthWorkerModule {}
