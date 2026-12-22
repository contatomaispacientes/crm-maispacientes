import type { RateLimitName } from '@crmsociais/shared';
import { normalizeIp } from '@nestjs/throttler';
import { hmacHex } from '../security/hmac';

export interface TrackerInput {
  ip: string;
  userId?: string;
  locationId?: string;
  /** Autorização do conector MCP (spec 14), posta no contexto pelo McpTokenGuard. */
  authorizationId?: string;
  /** Corpo cru: o guard roda antes do ZodValidationPipe, então nada aqui é confiável. */
  body?: unknown;
}

function bodyText(body: unknown, field: 'email' | 'token'): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const value = (body as Record<string, unknown>)[field];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Quem cada limite conta (FND-07.1). E-mail e token só entram como HMAC (FND-07.2). */
export function trackerFor(name: RateLimitName, input: TrackerInput, secret: string): string {
  // IPv6 por /64: quem tem um bloco inteiro não ganha um contador por endereço.
  const ip = normalizeIp(input.ip);
  switch (name) {
    case 'anonymous':
    case 'connect_invite':
    case 'mcp_token':
    case 'mcp_register':
    case 'mcp_authorize':
      return ip;
    case 'mcp_tools':
    case 'mcp_media':
      return input.authorizationId ? `mcp:${input.authorizationId}` : ip;
    case 'oauth':
      return input.userId ? `${ip}:${input.userId}` : ip;
    case 'authenticated':
    case 'agency_overview':
    case 'notifications_read':
    case 'notifications_write':
    case 'history_import':
      return input.userId ?? ip;
    case 'upload':
    case 'posts_write':
    case 'posts_bulk':
    case 'metrics_read':
    case 'imports':
    case 'exports':
    case 'reports':
      return `${input.userId ?? ip}:${input.locationId ?? ''}`;
    case 'auth': {
      const email = bodyText(input.body, 'email')?.toLowerCase();
      if (email) return `${ip}:${hmacHex(email, secret)}`;
      return input.userId ? `${ip}:${input.userId}` : ip;
    }
    case 'invite':
    case 'approval_public': {
      const token = bodyText(input.body, 'token');
      return token ? `${ip}:${hmacHex(token, secret)}` : ip;
    }
  }
}
