import { UuidSchema } from '@crmsociais/shared';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { processInTenant } from '../../common/tenant/tenant-jobs';
import { StorageAdapter } from '../../integrations/storage/storage.adapter';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AccountNotUsableError, GrantTokensService, refreshDue } from './grant-tokens.service';
import { ConnectionHealthService } from './health.service';
import {
  ACCOUNT_HEALTH_JOB,
  AVATAR_JOB,
  type AccountHealthJob,
  type AvatarJob,
  EXPIRY_NOTICE_JOB,
  type ExpiryNoticeJob,
  MARK_EXPIRED_JOB,
  type MarkExpiredJob,
  PENDING_GRANT_CLEANUP_JOB,
  type PendingGrantCleanupJob,
  SOCIAL_AUTH_QUEUE,
  type SocialAuthJob,
  TOKEN_REFRESH_JOB,
  type TokenRefreshJob,
  accountAvatarKey,
} from './social-auth-queue';

const EXPIRY_KINDS = new Set(['EXPIRY_7D', 'EXPIRY_1D']);

/** Consumidor da fila `social-auth` (processo worker): fotos, renovação, saúde e avisos. */
@Processor(SOCIAL_AUTH_QUEUE)
export class SocialAuthProcessor extends WorkerHost {
  private readonly logger = new Logger(SocialAuthProcessor.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly storage: StorageAdapter,
    private readonly tokens: GrantTokensService,
    private readonly health: ConnectionHealthService,
  ) {
    super();
  }

  process(job: Job<SocialAuthJob>): Promise<void> {
    return processInTenant(job, async () => {
      if (!job.data.locationId) throw new Error(`job ${job.name} sem sub-conta`);
      switch (job.name) {
        case AVATAR_JOB:
          return this.avatar(job.data as AvatarJob);
        case TOKEN_REFRESH_JOB:
          return this.tokenRefresh(job.data as TokenRefreshJob);
        case ACCOUNT_HEALTH_JOB:
          return this.accountHealth(job.data as AccountHealthJob);
        case MARK_EXPIRED_JOB:
          return this.health.markExpired(UuidSchema.parse((job.data as MarkExpiredJob).grantId));
        case EXPIRY_NOTICE_JOB: {
          const { accountId, kind } = job.data as ExpiryNoticeJob;
          if (!EXPIRY_KINDS.has(kind)) throw new Error('marco de aviso inválido');
          return this.health.expiryNotice(UuidSchema.parse(accountId), kind);
        }
        case PENDING_GRANT_CLEANUP_JOB:
          return this.health.discardPendingGrant(
            UuidSchema.parse((job.data as PendingGrantCleanupJob).grantId),
          );
        default:
          throw new Error(`job de social-auth desconhecido: ${job.name}`);
      }
    });
  }

  /**
   * CON-05.5: renova antes, se o grant estiver na janela (o token velho daria falso
   * `NEEDS_REAUTH`), e verifica. Erro temporário sobe: o job tenta de novo sem mudar o status.
   */
  private async accountHealth(data: AccountHealthJob): Promise<void> {
    const accountId = UuidSchema.parse(data.accountId);
    const account = await this.prisma.db.socialAccount.findFirst({
      where: { id: accountId, status: 'ACTIVE' },
      select: { grant: { select: { id: true, authProvider: true, accessExpiresAt: true } } },
    });
    if (!account?.grant) return;
    const { grant } = account;
    if (refreshDue(grant.authProvider, grant.accessExpiresAt, new Date())) {
      try {
        await this.tokens.refreshGrant(grant.id);
      } catch (error) {
        if (error instanceof AccountNotUsableError) return;
        throw error;
      }
    }
    await this.health.checkAccount(accountId);
  }

  /**
   * CON-05.1: erro temporário sobe e o BullMQ tenta de novo com espera crescente (CON-05.2).
   * Erro de autorização já marcou as contas (Regra 6): o job termina sem nova tentativa.
   */
  private async tokenRefresh(data: TokenRefreshJob): Promise<void> {
    const grantId = UuidSchema.parse(data.grantId);
    try {
      await this.tokens.refreshGrant(grantId);
    } catch (error) {
      if (error instanceof AccountNotUsableError) return;
      throw error;
    }
  }

  private async avatar(data: AvatarJob): Promise<void> {
    const { locationId, fromKey } = data;
    const accountId = UuidSchema.parse(data.accountId);
    if (!fromKey) return;
    // A chave vem de um payload: só se aceita a área temporária desta sub-conta.
    const prefix = `locations/${locationId}/oauth/`;
    if (!fromKey.startsWith(prefix) || fromKey.includes('..')) throw new Error('chave de foto inválida');

    const account = await this.prisma.db.socialAccount.findFirst({
      where: { id: accountId, locationId: locationId! },
      select: { id: true },
    });
    if (!account) {
      await this.storage.delete(fromKey);
      return;
    }
    const key = accountAvatarKey(locationId!, accountId);
    await this.storage.copy(fromKey, key);
    await this.prisma.db.socialAccount.updateMany({
      where: { id: accountId, locationId: locationId! },
      data: { avatarKey: key },
    });
    await this.storage.delete(fromKey);
  }

  /** Só ids: o payload não tem token, e o erro não vai além da mensagem. */
  @OnWorkerEvent('failed')
  onFailed(job: Job<SocialAuthJob> | undefined, error: Error) {
    this.logger.warn({
      msg: 'social_auth_job_failed',
      jobId: job?.id,
      job: job?.name,
      locationId: job?.data.locationId,
      attemptsMade: job?.attemptsMade,
      error: error.message,
    });
  }

  @OnWorkerEvent('error')
  onError(error: Error) {
    this.logger.warn(`worker social-auth: ${error.message}`);
  }
}
