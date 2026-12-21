import { Module } from '@nestjs/common';
import { BestTimesModule } from '../best-times/best-times.module';
import { ConnectionsModule } from '../connections/connections.module';
import { LabelsModule } from '../labels/labels.module';
import { MediaModule } from '../media/media.module';
import { PostsModule } from '../posts/posts.module';
import { McpController } from './mcp.controller';
import { MCP_SAFE_FETCH_DEPS, McpMediaService } from './mcp-media.service';
import { McpMediaSlots } from './mcp-media-slots';
import { McpServerFactory } from './mcp-server';
import { McpTenant } from './mcp-tenant';
import { McpTokenGuard } from './mcp-token.guard';
import { McpToolsService } from './mcp-tools.service';

/**
 * Ferramentas do conector MCP (spec 14, tarefa 4). A identificação do token fica no
 * `McpIdentityModule`, que precisa rodar antes do rate limit.
 */
@Module({
  imports: [PostsModule, MediaModule, BestTimesModule, LabelsModule, ConnectionsModule],
  controllers: [McpController],
  providers: [
    McpServerFactory,
    McpToolsService,
    McpMediaService,
    McpMediaSlots,
    McpTenant,
    McpTokenGuard,
    // Transporte padrão (`node:https`); os testes trocam por um servidor local.
    { provide: MCP_SAFE_FETCH_DEPS, useValue: {} },
  ],
})
export class McpModule {}
