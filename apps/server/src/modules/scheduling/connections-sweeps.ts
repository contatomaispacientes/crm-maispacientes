import type { SocialAuthProvider } from '@crmsociais/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS } from '../../infra/redis/redis.module';
// Cliente de sistema (permitido em modules/scheduling): lê só ids e prazos, entre sub-contas.
import { SystemPrismaService } from '../../prisma/system-prisma.service';
import { EXPIRY_NOTICE_HORIZON_MS, expiryNoticeKind } from '../connections/expiry-notice';
import { REFRESH_WINDOW_MS } from '../connections/grant-tokens.service';
import { SocialAuthQueue } from '../connections/social-auth-queue';
import { socialHealthDay } from './cleanup-day';
import { socialHealthKey, socialSweepKey } from './scheduler-keys';

export const SWEEP_INTERVAL_MS = 10 * 60_000;
/** As verificações diárias se espalham por até 60 min, para não estourar limite das redes. */
export const HEALTH_SPREAD_MS = 60 * 60_000;
/**
 * Renovação proativa pela varredura só onde a rede pede (tabela de provedores do design): o
 * TikTok, com acesso curto (`expires_in`, hoje 2 h) e janela de 1 h: a varredura de 10 min tem folga.
 * O Google renova no uso (`getCredentials` e a verificação diária).
 */
const SWEEP_REFRESH_PROVIDERS: SocialAuthProvider[] = ['TIKTOK'];

const BATCH_SIZE = 500;
/** Basta passar do período a que a marca se refere. */
const SWEEP_DONE_TTL_SECONDS = 2 * 60 * 60;
const HEALTH_DONE_TTL_SECONDS = 2 * 86_400;

const tenant = (row: { locationId: string; location: { agencyId: string } }) => ({
  agencyId: row.location.agencyId,
  locationId: row.locationId,
});

/** Lê em lotes por id, para varrer qualquer volume sem carregar tudo. */
async function forEachBatch<T extends { id: string }>(
  fetch: (afterId: string | undefined, take: number) => Promise<T[]>,
  handle: (row: T) => Promise<void>,
): Promise<number> {
  let count = 0;
  let afterId: string | undefined;
  for (;;) {
    const batch = await fetch(afterId, BATCH_SIZE);
    for (const row of batch) await handle(row);
    count += batch.length;
    if (batch.length < BATCH_SIZE) return count;
    afterId = batch[batch.length - 1]!.id;
  }
}

/**
 * Varreduras das conexões (spec 01, "Jobs e eventos"). Só enfileiram jobs com o tenant de cada
 * linha; quem decide e grava é o worker, com RLS. A marca no Redis é gravada depois de tudo
 * enfileirado: uma falha no meio repete a varredura, e o `jobId` e a Regra 7 evitam duplicar.
 */
@Injectable()
export class ConnectionsSweepsService {
  private readonly logger = new Logger(ConnectionsSweepsService.name);
  private running: Promise<void> | undefined;

  constructor(
    private readonly system: SystemPrismaService,
    private readonly queue: SocialAuthQueue,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Chamado a cada ciclo do scheduler. Nunca rejeita. */
  runIfDue(now = new Date()): Promise<void> {
    this.running ??= this.run(now)
      .catch((error: unknown) => {
        this.logger.warn(`varredura das conexões falhou: ${error instanceof Error ? error.message : error}`);
      })
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  private async run(now: Date): Promise<void> {
    const bucket = Math.floor(now.getTime() / SWEEP_INTERVAL_MS);
    if (!(await this.redis.exists(socialSweepKey(bucket)))) {
      await this.sweep(now, bucket);
      await this.redis.set(socialSweepKey(bucket), now.toISOString(), 'EX', SWEEP_DONE_TTL_SECONDS);
    }
    const day = socialHealthDay(now);
    if (day && !(await this.redis.exists(socialHealthKey(day)))) {
      await this.dailyHealth(day);
      await this.redis.set(socialHealthKey(day), now.toISOString(), 'EX', HEALTH_DONE_TTL_SECONDS);
    }
  }

  /** A cada 10 min: renovação, vencidos, pendentes vencidos e avisos de validade. */
  private async sweep(now: Date, bucket: number): Promise<void> {
    const hasActiveAccount = { accounts: { some: { status: 'ACTIVE' as const } } };
    const select = { id: true, locationId: true, location: { select: { agencyId: true } } };
    const after = (afterId: string | undefined) => (afterId ? { id: { gt: afterId } } : {});

    let refresh = 0;
    for (const provider of SWEEP_REFRESH_PROVIDERS) {
      const until = new Date(now.getTime() + REFRESH_WINDOW_MS[provider]!);
      refresh += await forEachBatch(
        (afterId, take) =>
          this.system.socialGrant.findMany({
            where: {
              status: 'ACTIVE',
              authProvider: provider,
              accessExpiresAt: { lte: until },
              ...hasActiveAccount,
              ...after(afterId),
            },
            select,
            orderBy: { id: 'asc' },
            take,
          }),
        (grant) =>
          this.queue.enqueueTokenRefresh(
            { ...tenant(grant), grantId: grant.id },
            `token-refresh-${grant.id}-${bucket}`,
          ),
      );
    }

    const expired = await forEachBatch(
      (afterId, take) =>
        this.system.socialGrant.findMany({
          where: { status: 'ACTIVE', reauthAt: { lt: now }, ...hasActiveAccount, ...after(afterId) },
          select,
          orderBy: { id: 'asc' },
          take,
        }),
      (grant) =>
        this.queue.enqueueMarkExpired(
          { ...tenant(grant), grantId: grant.id },
          { jobId: `mark-expired-${grant.id}-${bucket}` },
        ),
    );

    const pending = await forEachBatch(
      (afterId, take) =>
        this.system.socialGrant.findMany({
          where: { status: 'PENDING', pendingExpiresAt: { lt: now }, ...after(afterId) },
          select,
          orderBy: { id: 'asc' },
          take,
        }),
      (grant) =>
        this.queue.enqueuePendingGrantCleanup(
          { ...tenant(grant), grantId: grant.id },
          { jobId: `pending-grant-cleanup-${grant.id}-${bucket}` },
        ),
    );

    let notices = 0;
    await forEachBatch(
      (afterId, take) =>
        this.system.socialAccount.findMany({
          where: {
            status: 'ACTIVE',
            grant: { reauthAt: { gt: now, lte: new Date(now.getTime() + EXPIRY_NOTICE_HORIZON_MS) } },
            ...after(afterId),
          },
          select: { ...select, grant: { select: { reauthAt: true } } },
          orderBy: { id: 'asc' },
          take,
        }),
      async (account) => {
        const kind = account.grant?.reauthAt ? expiryNoticeKind(account.grant.reauthAt, now) : null;
        if (!kind) return;
        notices += 1;
        await this.queue.enqueueExpiryNotice(
          { ...tenant(account), accountId: account.id, kind },
          { jobId: `expiry-notice-${account.id}-${kind}-${bucket}` },
        );
      },
    );

    this.logger.log({ msg: 'social_sweep', bucket, refresh, expired, pending, notices });
  }

  /** Às 05:00 de São Paulo: uma verificação por conta `ACTIVE` (CON-05.5, NF6). */
  private async dailyHealth(day: string): Promise<void> {
    const enqueued = await forEachBatch(
      (afterId, take) =>
        this.system.socialAccount.findMany({
          where: { status: 'ACTIVE', ...(afterId && { id: { gt: afterId } }) },
          select: { id: true, locationId: true, location: { select: { agencyId: true } } },
          orderBy: { id: 'asc' },
          take,
        }),
      (account) =>
        this.queue.enqueueAccountHealth(
          { ...tenant(account), accountId: account.id },
          {
            jobId: `account-health-${account.id}-${day}`,
            delay: Math.floor(Math.random() * HEALTH_SPREAD_MS),
          },
        ),
    );
    this.logger.log({ msg: 'social_health_sweep', day, enqueued });
  }
}
