import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS } from '../../infra/redis/redis.module';
// Cliente de sistema (permitido em modules/scheduling): lê só os ids das agências.
import { SystemPrismaService } from '../../prisma/system-prisma.service';
import { NotificationsQueue } from '../notifications/notifications-queue';
import { notificationsCleanupDay } from './cleanup-day';
import { notificationsCleanupKey } from './scheduler-keys';

const BATCH_SIZE = 500;
/** Basta passar do dia a que a marca se refere. */
const DONE_TTL_SECONDS = 2 * 86_400;

/**
 * Limpeza das notificações com mais de 90 dias (NOT-01.7, spec 09 seção 3.4): uma vez por dia (marca
 * no Redis), enfileira um `notifications-cleanup` por agência. O `crm_system` lê só `agencies.id`;
 * quem apaga é o worker, no contexto da agência (RLS).
 */
@Injectable()
export class NotificationsCleanupSweepService {
  private readonly logger = new Logger(NotificationsCleanupSweepService.name);
  private running: Promise<void> | undefined;

  constructor(
    private readonly system: SystemPrismaService,
    private readonly queue: NotificationsQueue,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Chamado a cada ciclo do scheduler; roda uma vez por dia. Nunca rejeita. */
  runIfDue(now = new Date()): Promise<void> {
    this.running ??= this.run(now)
      .catch((error: unknown) => {
        this.logger.warn(
          `limpeza das notificações falhou: ${error instanceof Error ? error.message : error}`,
        );
      })
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  /** O desligamento espera a varredura em andamento. */
  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  private async run(now: Date): Promise<void> {
    const day = notificationsCleanupDay(now);
    if (!day || (await this.redis.exists(notificationsCleanupKey(day)))) return;
    let enqueued = 0;
    let afterId: string | undefined;
    for (;;) {
      const batch = await this.system.agency.findMany({
        where: afterId ? { id: { gt: afterId } } : {},
        select: { id: true },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
      });
      for (const agency of batch) await this.queue.enqueueCleanup(agency.id, day);
      enqueued += batch.length;
      if (batch.length < BATCH_SIZE) break;
      afterId = batch[batch.length - 1]!.id;
    }
    // Só depois de tudo enfileirado: uma falha no meio repete (o `jobId` por agência e dia segura).
    await this.redis.set(notificationsCleanupKey(day), now.toISOString(), 'EX', DONE_TTL_SECONDS);
    this.logger.log({ msg: 'notifications_cleanup_sweep', day, enqueued });
  }
}
