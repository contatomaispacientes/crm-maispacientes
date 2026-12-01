import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS } from '../../infra/redis/redis.module';
// Cliente de sistema (permitido em modules/scheduling): a busca atravessa as sub-contas.
import { SystemPrismaService } from '../../prisma/system-prisma.service';
import { MediaQueue } from '../media/media-queue';
import { cleanupDay } from './cleanup-day';
import { cleanupDoneKey } from './scheduler-keys';

const PENDING_MAX_AGE_MS = 24 * 3_600_000;
const BATCH_SIZE = 500;
/** Basta passar do dia a que a marca se refere. */
const DONE_TTL_SECONDS = 2 * 86_400;

/**
 * Limpeza diária dos uploads não confirmados (FND-09.5). Só lê ids e enfileira um `delete-object`
 * por asset com o tenant dele: quem apaga é o worker, com RLS.
 */
@Injectable()
export class AssetCleanupService {
  private readonly logger = new Logger(AssetCleanupService.name);
  private running: Promise<void> | undefined;

  constructor(
    private readonly system: SystemPrismaService,
    private readonly media: MediaQueue,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /**
   * Chamado a cada ciclo: roda a primeira vez que encontra o dia sem a marca depois das 04:00,
   * então um scheduler fora do ar nesse horário não perde o dia. Nunca rejeita.
   */
  runIfDue(now = new Date()): Promise<void> {
    this.running ??= this.run(now)
      .catch((error: unknown) => {
        this.logger.warn(`limpeza de uploads falhou: ${error instanceof Error ? error.message : error}`);
      })
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  /** Espera a limpeza em andamento, se houver. */
  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  private async run(now: Date): Promise<void> {
    const day = cleanupDay(now);
    if (!day || (await this.redis.exists(cleanupDoneKey(day)))) return;

    const createdBefore = new Date(now.getTime() - PENDING_MAX_AGE_MS);
    let enqueued = 0;
    let afterId: string | undefined;
    for (;;) {
      const batch = await this.system.asset.findMany({
        where: {
          status: 'PENDING',
          createdAt: { lt: createdBefore },
          ...(afterId && { id: { gt: afterId } }),
        },
        select: { id: true, locationId: true, location: { select: { agencyId: true } } },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
      });
      for (const asset of batch) {
        await this.media.enqueueDelete({
          assetId: asset.id,
          agencyId: asset.location.agencyId,
          locationId: asset.locationId,
        });
      }
      enqueued += batch.length;
      if (batch.length < BATCH_SIZE) break;
      afterId = batch[batch.length - 1]!.id;
    }

    // Só depois de tudo enfileirado: uma falha no meio repete a busca (o job é idempotente).
    await this.redis.set(cleanupDoneKey(day), now.toISOString(), 'EX', DONE_TTL_SECONDS);
    this.logger.log({ msg: 'asset_cleanup', day, enqueued });
  }
}
