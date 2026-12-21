import { SetMetadata } from '@nestjs/common';

export const MCP_ENDPOINT_METADATA = 'crm:mcp-endpoint';

/** Rota do conector MCP (spec 14): o `McpIdentityGuard` só lê o token do conector nela. */
export const McpEndpoint = () => SetMetadata(MCP_ENDPOINT_METADATA, true);
