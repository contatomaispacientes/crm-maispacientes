import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import type Redis from 'ioredis';
import { touchLiveness } from '../../common/observability/liveness';
import { REDIS, whenRedisReady } from '../../infra/redis/redis.module';
import { WORKER_HEARTBEAT_INTERVAL_MS, WORKER_HEARTBEAT_KEY } from './heartbeat-keys';

const REDIS_TIMEOUT_MS = 5_000;

/**
 * Heartbeat do processo `worker` (sem porta HTTP): a cada 15 s grava `worker:heartbeat` no Redis,
 * lido por `GET /health/worker`, e, se deu certo, o arquivo de vida do healthcheck do Compose.
 */
@Injectable()
export class WorkerHeartbeatService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(WorkerHeartbeatService.name);
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private current: Promise<void> | undefined;

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async onApplicationBootstrap() {
    await this.loop();
  }

  async onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.current;
  }

  /** Um batimento. Nunca rejeita. */
  beat(): Promise<void> {
    this.current ??= this.write().finally(() => {
      this.current = undefined;
    });
    return this.current;
  }

  private async loop(): Promise<void> {
    await this.beat();
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.loop(), WORKER_HEARTBEAT_INTERVAL_MS);
  }

  private async write(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        whenRedisReady(this.redis).then(() => this.redis.set(WORKER_HEARTBEAT_KEY, new Date().toISOString())),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), REDIS_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      this.logger.warn(`heartbeat do worker falhou: ${(error as Error).message}`);
      return;
    } finally {
      clearTimeout(timer);
    }
    await touchLiveness('worker');
  }
}
