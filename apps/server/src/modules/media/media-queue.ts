import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { enqueueForTenant, type TenantJobData } from '../../common/tenant/tenant-jobs';

export const MEDIA_QUEUE = 'media';
export const DELETE_OBJECT_JOB = 'delete-object';

/** Redis fora não pode deixar a requisição pendurada: o BullMQ espera a conexão voltar. */
const ENQUEUE_TIMEOUT_MS = 3_000;

/** A chave do objeto não vai no payload: o consumidor a monta com o tenant do job. */
export interface DeleteObjectJob extends TenantJobData {
  assetId: string;
}

@Injectable()
export class MediaQueue implements OnModuleInit {
  private readonly logger = new Logger(MediaQueue.name);

  constructor(@InjectQueue(MEDIA_QUEUE) private readonly queue: Queue<DeleteObjectJob>) {}

  onModuleInit() {
    // Sem ouvinte, o BullMQ despeja o erro de conexão no console.
    this.queue.on('error', (error) => this.logger.warn(`fila de mídia indisponível: ${error.message}`));
  }

  async enqueueDelete(data: DeleteObjectJob): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout ao enfileirar a exclusão')), ENQUEUE_TIMEOUT_MS);
    });
    const queue = {
      add: (name: string, payload: DeleteObjectJob) =>
        this.queue.add(name, payload, {
          attempts: 5,
          backoff: { type: 'exponential', delay: 30_000 },
          removeOnComplete: true,
          removeOnFail: { age: 7 * 86_400 },
        }),
    };
    try {
      await Promise.race([enqueueForTenant(queue, DELETE_OBJECT_JOB, data), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
