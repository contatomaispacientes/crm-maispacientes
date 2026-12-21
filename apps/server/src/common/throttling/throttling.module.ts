import { RATE_LIMITS, type RateLimitName } from '@crmsociais/shared';
import { type ExecutionContext, Module } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { ThrottlerModule, type ThrottlerModuleOptions } from '@nestjs/throttler';
import type Redis from 'ioredis';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { REDIS } from '../../infra/redis/redis.module';
import { tenantContext } from '../tenant/tenant-context';
import { isMcpToolCall } from './mcp-call';
import { RATE_LIMIT_METADATA } from './rate-limit.decorator';
import { rateLimitKey, RateLimitGuard } from './rate-limit.guard';
import { RedisThrottlerStorage } from './redis-throttler.storage';
import { trackerFor } from './trackers';

interface LimitedRequest {
  ip?: string;
  body?: unknown;
  params?: Record<string, string | undefined>;
}

const reflector = new Reflector();

/** Se o limite vale nesta requisição: o geral depende de haver usuário; os outros, da rota. */
function applies(name: RateLimitName, context: ExecutionContext): boolean {
  if (name === 'anonymous') return !tenantContext.get().userId;
  if (name === 'authenticated') return !!tenantContext.get().userId;
  const route = reflector.getAllAndOverride<RateLimitName[] | undefined>(RATE_LIMIT_METADATA, [
    context.getHandler(),
    context.getClass(),
  ]);
  if (!(route?.includes(name) ?? false)) return false;
  // Spec 14: no `/api/mcp`, os limites do conector contam só as chamadas de ferramenta.
  if (name === 'mcp_tools' || name === 'mcp_media') {
    const { body } = context.switchToHttp().getRequest<LimitedRequest>();
    return isMcpToolCall(body, name === 'mcp_media' ? 'enviar_midia' : undefined);
  }
  return true;
}

export function throttlerOptions(env: Env, redis: Redis): ThrottlerModuleOptions {
  return {
    storage: new RedisThrottlerStorage(redis),
    // Os cabeçalhos da biblioteca levam o nome do limite como sufixo; o guard manda só Retry-After.
    setHeaders: false,
    generateKey: (_context, tracker, name) => rateLimitKey(name, tracker),
    throttlers: (Object.keys(RATE_LIMITS) as RateLimitName[]).map((name) => ({
      name,
      limit: RATE_LIMITS[name].limit,
      ttl: RATE_LIMITS[name].ttlMs,
      skipIf: (context) => !applies(name, context),
      getTracker: (req: LimitedRequest) =>
        trackerFor(
          name,
          {
            ip: req.ip ?? '',
            userId: tenantContext.get().userId,
            authorizationId: tenantContext.get().mcpAuthorizationId,
            locationId: req.params?.['locationId'],
            body: req.body,
          },
          env.HASH_SECRET,
        ),
    })),
  };
}

/**
 * Rate limit de toda rota da api (ADR-003). O IdentityModule precisa ser importado antes deste
 * módulo, para o usuário já estar no contexto quando o limite for escolhido.
 */
@Module({
  imports: [ThrottlerModule.forRootAsync({ inject: [ENV, REDIS], useFactory: throttlerOptions })],
  providers: [{ provide: APP_GUARD, useClass: RateLimitGuard }],
})
export class ThrottlingModule {}
