import { Body, Controller, Delete, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Response } from 'express';
import { Public } from '../../common/auth/public.decorator';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import type { McpAuthenticatedRequest } from './mcp-auth-request';
import { McpEndpoint } from './mcp-endpoint.decorator';
import { McpServerFactory } from './mcp-server';
import { McpTokenGuard } from './mcp-token.guard';

/** Caminho do conector, fora do prefixo `/api/v1` (seção 3.1). */
export const MCP_PATH = 'api/mcp';

const NOT_ALLOWED = {
  jsonrpc: '2.0',
  error: { code: -32000, message: 'Método não permitido: o conector só aceita POST (modo sem estado).' },
  id: null,
};

/**
 * `POST /api/mcp`: transporte Streamable HTTP do SDK em modo sem estado (ADR-030), com um servidor
 * novo por pedido. Público para o JWT da tela; quem protege é o token do conector (`McpTokenGuard`,
 * depois do rate limit `mcp_tools`/`mcp_media` contado por autorização).
 */
@ApiExcludeController()
@Public()
@McpEndpoint()
@Controller(MCP_PATH)
export class McpController {
  constructor(private readonly servers: McpServerFactory) {}

  @Post()
  @UseGuards(McpTokenGuard)
  @RateLimit('mcp_tools', 'mcp_media')
  async handle(
    @Req() req: McpAuthenticatedRequest,
    @Res() res: Response,
    @Body() body: unknown,
  ): Promise<void> {
    const server = this.servers.create({ identity: req.mcpAuth!, ip: req.ip });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  @Get()
  @HttpCode(405)
  notAllowedGet(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Allow', 'POST');
    return NOT_ALLOWED;
  }

  @Delete()
  @HttpCode(405)
  notAllowedDelete(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Allow', 'POST');
    return NOT_ALLOWED;
  }
}
