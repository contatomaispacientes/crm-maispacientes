import { UuidSchema } from '@crmsociais/shared';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { processInTenant } from '../../common/tenant/tenant-jobs';
import { StorageAdapter } from '../../integrations/storage/storage.adapter';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AccountNotUsableError, GrantTokensService } from './grant-tokens.service';
import {
  AVATAR_JOB,
  type AvatarJob,
  SOCIAL_AUTH_QUEUE,
  type SocialAuthJob,
  TOKEN_REFRESH_JOB,
  type TokenRefreshJob,
  accountAvatarKey,
} from './social-auth-queue';

/** Consumidor da fila `social-auth` (processo worker): fotos e renovação de acesso. */
@Processor(SOCIAL_AUTH_QUEUE)
export class SocialAuthProcessor extends WorkerHost {
  private readonly logger = new Logger(SocialAuthProcessor.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly storage: StorageAdapter,
    private readonly tokens: GrantTokensService,
  ) {
    super();
  }

  process(job: Job<SocialAuthJob>): Promise<void> {
    return processInTenant(job, async () => {
      if (!job.data.locationId) throw new Error(`job ${job.name} sem sub-conta`);
      if (job.name === AVATAR_JOB) return this.avatar(job.data as AvatarJob);
      if (job.name === TOKEN_REFRESH_JOB) return this.tokenRefresh(job.data as TokenRefreshJob);
      throw new Error(`job de social-auth desconhecido: ${job.name}`);
    });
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
