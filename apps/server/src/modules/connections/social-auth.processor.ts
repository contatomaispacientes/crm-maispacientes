import { UuidSchema } from '@crmsociais/shared';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { processInTenant } from '../../common/tenant/tenant-jobs';
import { StorageAdapter } from '../../integrations/storage/storage.adapter';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AVATAR_JOB, type AvatarJob, SOCIAL_AUTH_QUEUE, accountAvatarKey } from './social-auth-queue';

/** Consumidor da fila `social-auth` (processo worker). Por ora só a cópia da foto. */
@Processor(SOCIAL_AUTH_QUEUE)
export class SocialAuthProcessor extends WorkerHost {
  private readonly logger = new Logger(SocialAuthProcessor.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly storage: StorageAdapter,
  ) {
    super();
  }

  process(job: Job<AvatarJob>): Promise<void> {
    return processInTenant(job, async () => {
      if (job.name !== AVATAR_JOB) throw new Error(`job de social-auth desconhecido: ${job.name}`);
      const { locationId, fromKey } = job.data;
      if (!locationId) throw new Error('job de foto sem sub-conta');
      const accountId = UuidSchema.parse(job.data.accountId);
      if (!fromKey) return;
      // A chave vem de um payload: só se aceita a área temporária desta sub-conta.
      const prefix = `locations/${locationId}/oauth/`;
      if (!fromKey.startsWith(prefix) || fromKey.includes('..')) throw new Error('chave de foto inválida');

      const account = await this.prisma.db.socialAccount.findFirst({
        where: { id: accountId, locationId },
        select: { id: true },
      });
      if (!account) {
        await this.storage.delete(fromKey);
        return;
      }
      const key = accountAvatarKey(locationId, accountId);
      await this.storage.copy(fromKey, key);
      await this.prisma.db.socialAccount.updateMany({
        where: { id: accountId, locationId },
        data: { avatarKey: key },
      });
      await this.storage.delete(fromKey);
    });
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<AvatarJob> | undefined, error: Error) {
    this.logger.warn({
      msg: 'social_auth_job_failed',
      jobId: job?.id,
      accountId: job?.data.accountId,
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
