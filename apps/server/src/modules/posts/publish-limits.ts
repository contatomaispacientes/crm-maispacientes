import type { SocialPlatform } from '@crmsociais/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import type { Env } from '../../config/env';
import { REDIS, whenRedisReady } from '../../infra/redis/redis.module';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import type { PublishJob } from './publish-queue';

/** Janela dos limitadores de saída (Regra 12). */
export const PUBLISH_RATE_WINDOW_MS = 60_000;

/**
 * Limites de saída por rede (Regra 12, AGE-NF5). `perQueue`: jobs por janela na fila inteira,
 * pelo limitador do BullMQ (o teto do app na rede); `perAccount`: publicações por janela numa conta.
 */
export const PUBLISH_LIMITS: Record<SocialPlatform, { perQueue: number; perAccount: number }> = {
  INSTAGRAM: { perQueue: 120, perAccount: 30 },
  FACEBOOK: { perQueue: 120, perAccount: 30 },
  TIKTOK: { perQueue: 60, perAccount: 6 },
  YOUTUBE: { perQueue: 20, perAccount: 30 },
};

/** Concorrência configurada da fila de uma rede. */
export function publishConcurrency(env: Env, platform: SocialPlatform): number {
  return env[`PUBLISH_CONCURRENCY_${platform}`];
}

export const publishRateKey = (accountId: string) => `publish-rate:${accountId}`;

/**
 * Janela fixa atômica: conta a publicação se couber e devolve 0; se não couber, não conta e devolve
 * quanto falta (ms) para a janela virar.
 */
const RESERVE_SCRIPT = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
if n <= tonumber(ARGV[1]) then return 0 end
redis.call('DECR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return tonumber(ARGV[2])
end
return ttl
`;

/** Redis lento ou fora não segura a publicação: o contador é proteção, não condição. */
const REDIS_TIMEOUT_MS = 1_000;

function withTimeout<T>(task: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Redis indisponível')), REDIS_TIMEOUT_MS);
  });
  return Promise.race([task, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Contador por conta (Regra 12): `publish-rate:<accountId>`, janela de 60 s. Só conta o job que vai
 * de fato reservar o destino (`QUEUED` nesta tentativa); job antigo ou repetido passa direto e o
 * `PublishService` o ignora. Roda no contexto do tenant do job (RLS).
 */
@Injectable()
export class PublishRateLimiter {
  private readonly logger = new Logger(PublishRateLimiter.name);

  constructor(
    private readonly prisma: AppPrismaService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** 0 = pode publicar agora; senão, quantos ms esperar. */
  async reserve(job: PublishJob): Promise<number> {
    const target = await this.prisma.db.postTarget.findFirst({
      where: { id: job.targetId, locationId: job.locationId, status: 'QUEUED', attempt: job.attempt },
      select: { accountId: true, platform: true },
    });
    if (!target) return 0;
    const { perAccount } = PUBLISH_LIMITS[target.platform];
    try {
      const wait = await withTimeout(
        whenRedisReady(this.redis).then(() =>
          this.redis.eval(
            RESERVE_SCRIPT,
            1,
            publishRateKey(target.accountId),
            perAccount,
            PUBLISH_RATE_WINDOW_MS,
          ),
        ),
      );
      return Math.max(0, Number(wait));
    } catch (error) {
      this.logger.warn({
        msg: 'publish_rate_unavailable',
        locationId: job.locationId,
        targetId: job.targetId,
        error: error instanceof Error ? error.message : 'desconhecido',
      });
      return 0;
    }
  }
}
