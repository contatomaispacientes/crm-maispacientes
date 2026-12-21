import type { Request } from 'express';
import type { McpTokenIdentity } from '../mcp-auth/mcp-token.service';

/** `mcpAuth` só existe quando o `McpIdentityGuard` validou o token do conector. */
export type McpAuthenticatedRequest = Request & { mcpAuth?: McpTokenIdentity };
