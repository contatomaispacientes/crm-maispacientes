import { type CanActivate, type ExecutionContext, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import type { McpAuthenticatedRequest } from './mcp-auth-request';

/** Endereço dos metadados do recurso (RFC 9728), anunciado no 401 (MCP-01.1). */
export function mcpResourceMetadataUrl(appUrl: string): string {
  return `${appUrl.replace(/\/+$/, '')}/.well-known/oauth-protected-resource/api/mcp`;
}

/**
 * `POST /api/mcp` sem token válido do conector: 401 com `WWW-Authenticate` apontando os metadados
 * do recurso, que é o que faz o Claude abrir o login (MCP-01.1). Roda depois do rate limit.
 */
@Injectable()
export class McpTokenGuard implements CanActivate {
  constructor(@Inject(ENV) private readonly env: Env) {}

  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const request = http.getRequest<McpAuthenticatedRequest>();
    if (request.mcpAuth) return true;
    const presented = request.headers.authorization !== undefined;
    const challenge = [
      `Bearer resource_metadata="${mcpResourceMetadataUrl(this.env.APP_URL)}"`,
      ...(presented ? ['error="invalid_token"'] : []),
    ].join(', ');
    http
      .getResponse<{ setHeader(name: string, value: string): void }>()
      .setHeader('WWW-Authenticate', challenge);
    throw new DomainException(
      'UNAUTHORIZED',
      'Conecte o Claude ao CRM de novo: o acesso do conector não vale mais.',
      HttpStatus.UNAUTHORIZED,
    );
  }
}
