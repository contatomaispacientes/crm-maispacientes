import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { tenantContext } from '../../common/tenant/tenant-context';
import type { McpAuthenticatedRequest } from './mcp-auth-request';
import { MCP_ENDPOINT_METADATA } from './mcp-endpoint.decorator';
import { MCP_TOKEN_VERIFIER, type McpTokenVerifier } from './mcp-token-verifier';

/**
 * Guard global que roda logo depois do `AuthIdentityGuard` e antes do rate limit (a ordem dos
 * módulos no `ApiModule`): nas rotas `@McpEndpoint()`, identifica o token do conector e grava
 * usuário, agência e autorização no contexto, para o limite `mcp_tools`/`mcp_media` contar por
 * autorização (MCP-05.3). Nunca recusa: quem recusa com 401 é o `McpTokenGuard`, depois do limite.
 */
@Injectable()
export class McpIdentityGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(MCP_TOKEN_VERIFIER) private readonly verifier: McpTokenVerifier,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isMcp = this.reflector.getAllAndOverride<boolean>(MCP_ENDPOINT_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!isMcp) return true;
    const request = context.switchToHttp().getRequest<McpAuthenticatedRequest>();
    const token = bearerOf(request.headers.authorization);
    if (!token) return true;
    const identity = await this.verifier.verify(token);
    if (identity) {
      request.mcpAuth = identity;
      tenantContext.set({
        userId: identity.userId,
        agencyId: identity.agencyId,
        mcpAuthorizationId: identity.authorizationId,
      });
    }
    return true;
  }
}

function bearerOf(header: string | undefined): string | undefined {
  const [scheme, token, extra] = header?.split(' ') ?? [];
  return scheme === 'Bearer' && token && extra === undefined ? token : undefined;
}
