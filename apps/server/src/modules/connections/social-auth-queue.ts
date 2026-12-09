import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { JobsOptions, Queue } from 'bullmq';
import { enqueueForTenant, type TenantJobData } from '../../common/tenant/tenant-jobs';

export const SOCIAL_AUTH_QUEUE = 'social-auth';
export const AVATAR_JOB = 'avatar';
export const TOKEN_REFRESH_JOB = 'token-refresh';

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

/** Renovação do acesso de um grant (CON-05.1, CON-05.2). Nenhum token no payload. */
export interface TokenRefreshJob extends TenantJobData {
  locationId: string;
  grantId: string;
}

export type SocialAuthJob = AvatarJob | TokenRefreshJob;

/** Tentativas por job (tabela "Jobs e eventos" do design). */
const OPTIONS: Record<typeof AVATAR_JOB | typeof TOKEN_REFRESH_JOB, JobsOptions> = {
  [AVATAR_JOB]: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 30_000 },
    removeOnComplete: true,
    removeOnFail: { age: 7 * 86_400 },
  },
  // 8 tentativas, exponencial a partir de 60 s: cerca de 4 h de insistência (CON-05.2).
  [TOKEN_REFRESH_JOB]: {
    attempts: 8,
    backoff: { type: 'exponential', delay: 60_000 },
    removeOnComplete: true,
    removeOnFail: { age: 7 * 86_400 },
  },
};

@Injectable()
export class SocialAuthQueue implements OnModuleInit {
  private readonly logger = new Logger(SocialAuthQueue.name);

  constructor(@InjectQueue(SOCIAL_AUTH_QUEUE) private readonly queue: Queue<SocialAuthJob>) {}

  onModuleInit() {
    this.queue.on('error', (error) => this.logger.warn(`fila social-auth indisponível: ${error.message}`));
  }

  enqueueAvatar(data: AvatarJob): Promise<void> {
    return this.enqueue(AVATAR_JOB, data);
  }

  /** `jobId` sem `:` (o varredor da tarefa 11 passa `token-refresh-<grantId>-<bucket>`). */
  enqueueTokenRefresh(data: TokenRefreshJob, jobId: string): Promise<void> {
    return this.enqueue(TOKEN_REFRESH_JOB, data, jobId);
  }

  private async enqueue(name: keyof typeof OPTIONS, data: SocialAuthJob, jobId?: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout ao enfileirar ${name}`)), ENQUEUE_TIMEOUT_MS);
    });
    const queue = {
      add: (jobName: string, payload: SocialAuthJob, opts?: { jobId?: string }) =>
        this.queue.add(jobName, payload, { ...OPTIONS[name], ...opts }),
    };
    try {
      await Promise.race([enqueueForTenant(queue, name, data, jobId ? { jobId } : undefined), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Chave final da foto de uma conta (data-model, `social_accounts.avatar_key`). */
export const accountAvatarKey = (locationId: string, accountId: string) =>
  `locations/${locationId}/social-accounts/${accountId}/avatar`;
