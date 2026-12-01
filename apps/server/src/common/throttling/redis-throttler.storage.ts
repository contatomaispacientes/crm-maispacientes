import type { ThrottlerStorage } from '@nestjs/throttler';
import type Redis from 'ioredis';

/** Redis travado (conectado, sem responder) conta como indisponível. */
const COMMAND_TIMEOUT_MS = 1_000;

/**
 * Janela fixa, atômica: conta e, na primeira batida (ou se a chave ficou sem prazo), define a
 * expiração. Devolve { batidas, ms restantes }.
 */
const HIT_SCRIPT = `
local hits = redis.call('INCR', KEYS[1])
local pttl = redis.call('PTTL', KEYS[1])
if pttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  pttl = tonumber(ARGV[1])
end
return { hits, pttl }
`;

export class RateLimitStorageError extends Error {
  constructor(cause: unknown) {
    super('Armazenamento do rate limit indisponível', { cause });
    this.name = 'RateLimitStorageError';
  }
}

/** Contadores no Redis, compartilhados entre réplicas da api (FND-07.3, ADR-011). */
export class RedisThrottlerStorage implements ThrottlerStorage {
  constructor(private readonly redis: Redis) {}

  async increment(key: string, ttl: number, limit: number) {
    const [totalHits, pttl] = await this.hit(key, ttl);
    const secondsLeft = Math.max(1, Math.ceil(pttl / 1000));
    const isBlocked = totalHits > limit;
    return {
      totalHits,
      timeToExpire: secondsLeft,
      isBlocked,
      timeToBlockExpire: isBlocked ? secondsLeft : 0,
    };
  }

  private async hit(key: string, ttl: number): Promise<[number, number]> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), COMMAND_TIMEOUT_MS);
    });
    try {
      const result = await Promise.race([this.redis.eval(HIT_SCRIPT, 1, key, ttl), timeout]);
      return result as [number, number];
    } catch (error) {
      throw new RateLimitStorageError(error);
    } finally {
      clearTimeout(timer);
    }
  }
}
