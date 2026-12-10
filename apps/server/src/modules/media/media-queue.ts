import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { JobsOptions, Queue } from 'bullmq';
import { enqueueForTenant, type TenantJobData } from '../../common/tenant/tenant-jobs';

export const MEDIA_QUEUE = 'media';
export const DELETE_OBJECT_JOB = 'delete-object';
export const ASSET_PROBE_JOB = 'asset-probe';

/** Redis fora não pode deixar a requisição pendurada: o BullMQ espera a conexão voltar. */
const ENQUEUE_TIMEOUT_MS = 3_000;

/** Só ids (AGE-NF6). A chave do objeto não vai no payload: o consumidor a monta com o tenant do job. */
export interface AssetJob extends TenantJobData {
  assetId: string;
}
export type DeleteObjectJob = AssetJob;
export type AssetProbeJob = AssetJob;

@Injectable()
export class MediaQueue implements OnModuleInit {
  private readonly logger = new Logger(MediaQueue.name);

  constructor(@InjectQueue(MEDIA_QUEUE) private readonly queue: Queue<AssetJob>) {}

  onModuleInit() {
    // Sem ouvinte, o BullMQ despeja o erro de conexão no console.
    this.queue.on('error', (error) => this.logger.warn(`fila de mídia indisponível: ${error.message}`));
  }

  enqueueDelete(data: DeleteObjectJob): Promise<void> {
    return this.enqueue(DELETE_OBJECT_JOB, data, {
      attempts: 5,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: true,
      removeOnFail: { age: 7 * 86_400 },
    });
  }

  /** AGE-02.1: medição depois do `complete`. O `jobId` evita medir duas vezes o mesmo envio. */
  enqueueProbe(data: AssetProbeJob): Promise<void> {
    return this.enqueue(ASSET_PROBE_JOB, data, {
      jobId: `${ASSET_PROBE_JOB}-${data.assetId}`,
      attempts: 3,
      backoff: { type: 'exponential', delay: 10_000 },
      removeOnComplete: { age: 86_400 },
      removeOnFail: { age: 7 * 86_400 },
    });
  }

  private async enqueue(name: string, data: AssetJob, opts: JobsOptions): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout ao enfileirar ${name}`)), ENQUEUE_TIMEOUT_MS);
    });
    const queue = { add: (jobName: string, payload: AssetJob) => this.queue.add(jobName, payload, opts) };
    try {
      await Promise.race([enqueueForTenant(queue, name, data), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
