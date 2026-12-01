import { UuidSchema } from '@crmsociais/shared';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { processInTenant } from '../../common/tenant/tenant-jobs';
import { StorageAdapter } from '../../integrations/storage/storage.adapter';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { assetStorageKey } from './asset-key';
import { DELETE_OBJECT_JOB, type DeleteObjectJob, MEDIA_QUEUE } from './media-queue';

/** Consumidor da fila `media` (processo worker). */
@Processor(MEDIA_QUEUE)
export class MediaProcessor extends WorkerHost {
  private readonly logger = new Logger(MediaProcessor.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly storage: StorageAdapter,
  ) {
    super();
  }

  process(job: Job<DeleteObjectJob>): Promise<void> {
    return processInTenant(job, async () => {
      if (job.name !== DELETE_OBJECT_JOB) throw new Error(`job de mídia desconhecido: ${job.name}`);
      const { locationId } = job.data;
      if (!locationId) throw new Error('job de mídia sem sub-conta');
      const id = UuidSchema.parse(job.data.assetId);

      // A linha sai primeiro, e só se ainda estiver pendente: um envio confirmado entre o
      // enfileiramento (limpeza, FND-09.5) e a execução fica intacto.
      const removed = await this.prisma.db.asset.deleteMany({ where: { id, locationId, status: 'PENDING' } });
      if (removed.count === 0 && (await this.prisma.db.asset.count({ where: { id, locationId } })) > 0)
        return;
      await this.storage.delete(assetStorageKey(locationId, id));
    });
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<DeleteObjectJob> | undefined, error: Error) {
    this.logger.warn({
      msg: 'media_job_failed',
      jobId: job?.id,
      assetId: job?.data.assetId,
      locationId: job?.data.locationId,
      attemptsMade: job?.attemptsMade,
      error: error.message,
    });
  }

  @OnWorkerEvent('error')
  onError(error: Error) {
    this.logger.warn(`worker de mídia: ${error.message}`);
  }
}
