import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { enqueueForTenant, type TenantJobData } from '../../common/tenant/tenant-jobs';

export const SOCIAL_AUTH_QUEUE = 'social-auth';
export const AVATAR_JOB = 'avatar';

/** Redis fora não pode deixar a requisição pendurada (mesma regra da fila de mídia). */
const ENQUEUE_TIMEOUT_MS = 3_000;

/**
 * Cópia da foto da conta para o storage (CON-04.4). `fromKey` é a foto temporária que a
 * confirmação não conseguiu copiar; o consumidor só aceita chave de `locations/{locationId}/oauth/`.
 */
export interface AvatarJob extends TenantJobData {
  accountId: string;
  fromKey?: string;
}

@Injectable()
export class SocialAuthQueue implements OnModuleInit {
  private readonly logger = new Logger(SocialAuthQueue.name);

  constructor(@InjectQueue(SOCIAL_AUTH_QUEUE) private readonly queue: Queue<AvatarJob>) {}

  onModuleInit() {
    this.queue.on('error', (error) => this.logger.warn(`fila social-auth indisponível: ${error.message}`));
  }

  async enqueueAvatar(data: AvatarJob): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout ao enfileirar a foto')), ENQUEUE_TIMEOUT_MS);
    });
    const queue = {
      add: (name: string, payload: AvatarJob) =>
        this.queue.add(name, payload, {
          attempts: 3,
          backoff: { type: 'exponential', delay: 30_000 },
          removeOnComplete: true,
          removeOnFail: { age: 7 * 86_400 },
        }),
    };
    try {
      await Promise.race([enqueueForTenant(queue, AVATAR_JOB, data), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Chave final da foto de uma conta (data-model, `social_accounts.avatar_key`). */
export const accountAvatarKey = (locationId: string, accountId: string) =>
  `locations/${locationId}/social-accounts/${accountId}/avatar`;
