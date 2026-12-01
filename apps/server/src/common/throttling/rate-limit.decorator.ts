import type { RateLimitName } from '@crmsociais/shared';
import { SetMetadata } from '@nestjs/common';

export const RATE_LIMIT_METADATA = 'crm:rate-limit';

/** Limites que só valem onde a rota pede; `anonymous` e `authenticated` valem sozinhos. */
export type RouteRateLimit = Extract<RateLimitName, 'auth' | 'invite' | 'upload'>;

/** Soma o limite específico ao geral da rota (FND-07.1): `@RateLimit('auth')`. */
export const RateLimit = (name: RouteRateLimit) => SetMetadata(RATE_LIMIT_METADATA, name);
