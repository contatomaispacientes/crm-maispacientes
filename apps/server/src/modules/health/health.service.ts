import { Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS, whenRedisReady } from '../../infra/redis/redis.module';
import { SystemPrismaService } from '../../prisma/system-prisma.service';
import { HEARTBEAT_KEY, HEARTBEAT_MAX_AGE_MS } from '../scheduling/scheduler-keys';
import { WORKER_HEARTBEAT_KEY, WORKER_HEARTBEAT_MAX_AGE_MS } from './heartbeat-keys';

export type CheckResult = 'ok' | 'error';

export interface HealthReport {
  status: 'ok' | 'degraded';
  checks: { database: CheckResult; redis: CheckResult };
}

export interface SchedulerReport {
  status: 'ok' | 'degraded';
  lastHeartbeatAt: string | null;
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
    // Cliente de sistema (permitido em modules/health): o health não tem tenant.
    private readonly system: SystemPrismaService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** FND-12.2: sem heartbeat, ilegível ou com mais de 2 min (ou Redis fora) é falha. */
  checkScheduler(): Promise<SchedulerReport> {
    return this.readHeartbeat(HEARTBEAT_KEY, HEARTBEAT_MAX_AGE_MS);
  }

  /** Mesma regra para o worker, que grava `worker:heartbeat` a cada 15 s. */
  checkWorker(): Promise<SchedulerReport> {
    return this.readHeartbeat(WORKER_HEARTBEAT_KEY, WORKER_HEARTBEAT_MAX_AGE_MS);
  }

  private async readHeartbeat(key: string, maxAgeMs: number): Promise<SchedulerReport> {
    let heartbeat: string | null = null;
    await probe(async () => {
      await whenRedisReady(this.redis);
      heartbeat = await this.redis.get(key);
    });
    const at = Date.parse(heartbeat ?? '');
    if (Number.isNaN(at)) return { status: 'degraded', lastHeartbeatAt: null };
    return {
      status: Date.now() - at <= maxAgeMs ? 'ok' : 'degraded',
      lastHeartbeatAt: new Date(at).toISOString(),
    };
  }

  async check(): Promise<HealthReport> {
    const [database, redis] = await Promise.all([
      probe(() => this.system.$queryRaw`SELECT 1`),
      // Logo após subir (ou reconectando) a conexão ainda não está pronta: espera dentro do mesmo prazo.
      probe(async () => {
        await whenRedisReady(this.redis);
        return this.redis.ping();
      }),
    ]);
    return { status: database === 'ok' && redis === 'ok' ? 'ok' : 'degraded', checks: { database, redis } };
  }
}
