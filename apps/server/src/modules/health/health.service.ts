import { Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import type { Pool } from 'pg';
import { PG_POOL } from '../../infra/database/database.module';
import { REDIS, whenRedisReady } from '../../infra/redis/redis.module';

export type CheckResult = 'ok' | 'error';

export interface HealthReport {
  status: 'ok' | 'degraded';
  checks: { database: CheckResult; redis: CheckResult };
}

const CHECK_TIMEOUT_MS = 2_000;

function probe(task: () => Promise<unknown>): Promise<CheckResult> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), CHECK_TIMEOUT_MS);
  });
  return Promise.race([task(), timeout])
    .then(
      () => 'ok' as const,
      () => 'error' as const,
    )
    .finally(() => clearTimeout(timer));
}

@Injectable()
export class HealthService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async check(): Promise<HealthReport> {
    const [database, redis] = await Promise.all([
      probe(() => this.pool.query('SELECT 1')),
      // Logo após subir (ou reconectando) a conexão ainda não está pronta: espera dentro do mesmo prazo.
      probe(async () => {
        await whenRedisReady(this.redis);
        return this.redis.ping();
      }),
    ]);
    return { status: database === 'ok' && redis === 'ok' ? 'ok' : 'degraded', checks: { database, redis } };
  }
}
