import type { RateLimitName } from '@crmsociais/shared';
import { type ExecutionContext, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
  type ThrottlerLimitDetail,
  type ThrottlerModuleOptions,
  type ThrottlerRequest,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { DEFAULT_ERRORS, DomainException } from '../filters/domain-exception.filter';
import { hmacHex } from '../security/hmac';
import { RateLimitStorageError } from './redis-throttler.storage';

/** Sem contador, estas rotas não atendem (FND-07.4, ADR-003). */
const FAIL_CLOSED: ReadonlySet<string> = new Set<RateLimitName>([
  'auth',
  'invite',
  'oauth',
  'connect_invite',
  'approval_public',
  // Spec 14: o servidor de autorização do conector também fecha sem contador.
  'mcp_register',
  'mcp_authorize',
  'mcp_token',
]);

/** Chave no Redis: um contador por limite e rastreador, comum a todas as rotas. */
export function rateLimitKey(name: string, tracker: string) {
  return `rl:${name}:${tracker}`;
}

/** ThrottlerGuard com as respostas da API: 429 com `Retry-After` e 503 com o Redis fora. */
@Injectable()
export class RateLimitGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storage: ThrottlerStorage,
    reflector: Reflector,
    @Inject(ENV) private readonly env: Env,
  ) {
    super(options, storage, reflector);
  }

  protected override async handleRequest(props: ThrottlerRequest): Promise<boolean> {
    try {
      return await super.handleRequest(props);
    } catch (error) {
      if (!(error instanceof RateLimitStorageError)) throw error;
      if (!FAIL_CLOSED.has(props.throttler.name ?? '')) return true;
      throw new DomainException(
        DEFAULT_ERRORS[503]!.code,
        DEFAULT_ERRORS[503]!.message,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }

  protected override async throwThrottlingException(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    this.getRequestResponse(context).res.setHeader('Retry-After', detail.timeToBlockExpire);
    // FND-07.2: o rastreador vai em hash; nunca IP, e-mail ou token em claro no log.
    this.logger.warn({
      msg: 'rate_limited',
      limit: detail.key.split(':')[1],
      tracker: hmacHex(detail.tracker, this.env.HASH_SECRET),
    });
    throw new DomainException(
      DEFAULT_ERRORS[429]!.code,
      DEFAULT_ERRORS[429]!.message,
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
