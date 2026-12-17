import { randomUUID } from 'node:crypto';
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
import { AlertsSweepService } from './alerts-sweep';
import { AssetCleanupService } from './asset-cleanup.service';
import { ConnectionsSweepsService } from './connections-sweeps';
import { DISPATCH_INTERVAL_MS, Dispatcher } from './dispatcher';
import { MetricsSweepService } from './metrics-sweep';
import { NotificationsCleanupSweepService } from './notifications-cleanup-sweep';
import { ReportsSweepService } from './reports-sweep';
import { QueuesSweepService } from './queues-sweep';
import { SeriesSweepService } from './series-sweep';
import {
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_KEY,
  LOCK_KEY,
  LOCK_TTL_MS,
  STANDBY_INTERVAL_MS,
} from './scheduler-keys';

const REDIS_TIMEOUT_MS = 5_000;

/**
 * Pega a trava livre (como um `SET NX PX`) ou renova a própria, e grava o heartbeat no mesmo
 * passo: num script, ninguém troca de dono entre conferir e escrever.
 */
const ACQUIRE_OR_RENEW = `
local owner = redis.call('GET', KEYS[1])
if owner and owner ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
redis.call('SET', KEYS[2], ARGV[3])
return 1`;

/** Solta a trava só se ainda for desta instância. */
const RELEASE = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`;

function withTimeout<T>(task: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout do Redis')), REDIS_TIMEOUT_MS);
  });
  return Promise.race([task, timeout]).finally(() => clearTimeout(timer));
}

/** Instância única e heartbeat (FND-12.3). Só a dona da trava executa o trabalho agendado. */
@Injectable()
export class SchedulerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SchedulerService.name);
  private readonly instanceId = randomUUID();
  private leader = false;
  private stopped = false;
  private timer: NodeJS.Timeout | undefined;
  private dispatchTimer: NodeJS.Timeout | undefined;
  private current: Promise<void> | undefined;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly cleanup: AssetCleanupService,
    private readonly sweeps: ConnectionsSweepsService,
    private readonly dispatcher: Dispatcher,
    private readonly metrics: MetricsSweepService,
    private readonly series: SeriesSweepService,
    private readonly queues: QueuesSweepService,
    private readonly reports: ReportsSweepService,
    private readonly notifications: NotificationsCleanupSweepService,
    private readonly alerts: AlertsSweepService,
  ) {}

  get isLeader(): boolean {
    return this.leader;
  }

  async onApplicationBootstrap() {
    await this.loop();
    this.dispatchLoop();
  }

  /** Antes de o Redis desconectar: solta a trava para a outra instância não esperar os 60 s. */
  async onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.dispatchTimer);
    await this.current;
    // O ciclo do dispatcher em andamento termina antes de o banco e o Redis fecharem.
    await this.dispatcher.idle();
    await this.cleanup.idle();
    await this.sweeps.idle();
    await this.metrics.idle();
    await this.series.idle();
    await this.queues.idle();
    await this.reports.idle();
    await this.notifications.idle();
    await this.alerts.idle();
    if (!this.leader) return;
    this.leader = false;
    await withTimeout(this.redis.eval(RELEASE, 1, LOCK_KEY, this.instanceId)).catch((error: Error) => {
      this.logger.warn(`não soltou a trava (expira sozinha): ${error.message}`);
    });
  }

  /** Um ciclo: disputa ou renova a trava e, com ela, faz o trabalho da vez. Nunca rejeita. */
  tick(): Promise<void> {
    this.current ??= this.cycle().finally(() => {
      this.current = undefined;
    });
    return this.current;
  }

  /** Despacho (Regra 5): só a dona da trava (FND-12.3). Nunca rejeita. */
  async dispatchIfLeader(): Promise<boolean> {
    if (!this.leader || this.stopped) return false;
    await this.dispatcher.tick();
    return true;
  }

  /** Ciclo próprio de 5 s, ao lado do heartbeat de 15 s; o próximo só começa depois do anterior. */
  private dispatchLoop(): void {
    if (this.stopped) return;
    this.dispatchTimer = setTimeout(() => {
      void this.dispatchIfLeader().finally(() => this.dispatchLoop());
    }, DISPATCH_INTERVAL_MS);
  }

  private async loop(): Promise<void> {
    await this.tick();
    if (this.stopped) return;
    this.timer = setTimeout(
      () => void this.loop(),
      this.leader ? HEARTBEAT_INTERVAL_MS : STANDBY_INTERVAL_MS,
    );
  }

  private async cycle(): Promise<void> {
    const wasLeader = this.leader;
    try {
      const result = await withTimeout(
        whenRedisReady(this.redis).then(() =>
          this.redis.eval(
            ACQUIRE_OR_RENEW,
            2,
            LOCK_KEY,
            HEARTBEAT_KEY,
            this.instanceId,
            LOCK_TTL_MS,
            new Date().toISOString(),
          ),
        ),
      );
      this.leader = result === 1;
      // Vivo e falando com o Redis (dona da trava ou em espera): healthcheck do Compose.
      await touchLiveness('scheduler');
    } catch (error) {
      // Sem confirmar a trava, não age como dona.
      this.leader = false;
      this.logger.warn(`ciclo do scheduler falhou: ${(error as Error).message}`);
      return;
    }
    if (this.leader !== wasLeader) {
      this.logger.log(this.leader ? 'trava obtida: scheduler ativo' : 'trava perdida: em espera');
    } else if (!this.leader) {
      this.logger.debug('outra instância tem a trava: em espera');
    }
    // Em segundo plano: uma limpeza ou varredura grande não pode atrasar o heartbeat.
    if (this.leader && !this.stopped) {
      void this.cleanup.runIfDue();
      void this.sweeps.runIfDue();
      void this.metrics.runIfDue();
      void this.series.runIfDue();
      void this.queues.runIfDue();
      void this.reports.runIfDue();
      void this.notifications.runIfDue();
      void this.alerts.runIfDue();
    }
  }
}
