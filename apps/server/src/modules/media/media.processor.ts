import { UuidSchema } from '@crmsociais/shared';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { processInTenant } from '../../common/tenant/tenant-jobs';
import { StorageAdapter } from '../../integrations/storage/storage.adapter';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { assetStorageKey } from './asset-key';
import { probeAsset } from './asset-probe';
import { ASSET_PROBE_JOB, type AssetJob, DELETE_OBJECT_JOB, MEDIA_QUEUE } from './media-queue';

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

  process(job: Job<AssetJob>): Promise<void> {
    return processInTenant(job, async () => {
      const { locationId } = job.data;
      if (!locationId) throw new Error('job de mídia sem sub-conta');
      const id = UuidSchema.parse(job.data.assetId);
      if (job.name === DELETE_OBJECT_JOB) return this.deleteObject(locationId, id);
      if (job.name === ASSET_PROBE_JOB) return this.probe(locationId, id);
      throw new Error(`job de mídia desconhecido: ${job.name}`);
    });
  }

  /**
   * AGE-02.1, ADR-021: largura, altura e duração lidas dos cabeçalhos no storage. Asset que sumiu
   * ou não está pronto encerra sem erro; falha do storage sobe para nova tentativa.
   */
  private async probe(locationId: string, id: string): Promise<void> {
    const asset = await this.prisma.db.asset.findFirst({
      where: { id, locationId, status: 'READY' },
      select: { kind: true, mime: true, sizeBytes: true },
    });
    if (!asset || asset.kind === 'DOCUMENT') return;
    const key = assetStorageKey(locationId, id);
    const measures = await probeAsset(
      (offset, length) => this.storage.readRange(key, offset, length),
      Number(asset.sizeBytes),
      asset.mime,
    );
    await this.prisma.db.asset.updateMany({ where: { id, locationId, status: 'READY' }, data: measures });
  }

  private async deleteObject(locationId: string, id: string): Promise<void> {
    // A linha sai primeiro, e só se ainda estiver pendente: um envio confirmado entre o
    // enfileiramento (limpeza, FND-09.5) e a execução fica intacto.
    const removed = await this.prisma.db.asset.deleteMany({ where: { id, locationId, status: 'PENDING' } });
    if (removed.count === 0 && (await this.prisma.db.asset.count({ where: { id, locationId } })) > 0) return;
    await this.storage.delete(assetStorageKey(locationId, id));
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<AssetJob> | undefined, error: Error) {
    this.logger.warn({
      msg: 'media_job_failed',
      jobId: job?.id,
      job: job?.name,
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
