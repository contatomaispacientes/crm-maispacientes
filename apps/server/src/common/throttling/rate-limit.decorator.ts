import type { RateLimitName } from '@crmsociais/shared';
import { SetMetadata } from '@nestjs/common';

export const RATE_LIMIT_METADATA = 'crm:rate-limit';

/** Limites que só valem onde a rota pede; `anonymous` e `authenticated` valem sozinhos. */
export type RouteRateLimit = Exclude<RateLimitName, 'anonymous' | 'authenticated'>;

/**
 * Soma limites específicos ao geral da rota (FND-07.1): `@RateLimit('auth')`. Com mais de um
 * (`@RateLimit('connect_invite', 'oauth')`), todos valem.
 */
export const RateLimit = (...names: [RouteRateLimit, ...RouteRateLimit[]]) =>
  SetMetadata(RATE_LIMIT_METADATA, names);
