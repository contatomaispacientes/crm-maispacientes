import { createHmac } from 'node:crypto';
import type { RateLimitName } from '@crmsociais/shared';
import { normalizeIp } from '@nestjs/throttler';

export interface TrackerInput {
  ip: string;
  userId?: string;
  locationId?: string;
  /** Corpo cru: o guard roda antes do ZodValidationPipe, então nada aqui é confiável. */
  body?: unknown;
}

export function hmacHex(value: string, secret: string): string {
  return createHmac('sha256', secret).update(value).digest('hex');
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
      return ip;
    case 'authenticated':
      return input.userId ?? ip;
    case 'upload':
      return `${input.userId ?? ip}:${input.locationId ?? ''}`;
    case 'auth': {
      const email = bodyText(input.body, 'email')?.toLowerCase();
      if (email) return `${ip}:${hmacHex(email, secret)}`;
      return input.userId ? `${ip}:${input.userId}` : ip;
    }
    case 'invite': {
      const token = bodyText(input.body, 'token');
      return token ? `${ip}:${hmacHex(token, secret)}` : ip;
    }
  }
}
