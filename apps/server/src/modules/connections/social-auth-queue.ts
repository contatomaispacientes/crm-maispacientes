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

export const ACCOUNT_HEALTH_JOB = 'account-health';
export const MARK_EXPIRED_JOB = 'mark-expired';
export const EXPIRY_NOTICE_JOB = 'expiry-notice';
export const PENDING_GRANT_CLEANUP_JOB = 'pending-grant-cleanup';

/** Verificação diária de uma conta `ACTIVE` (CON-05.5, CON-NF6). */
export interface AccountHealthJob extends TenantJobData {
  locationId: string;
  accountId: string;
}

/** Grant com `reauth_at` no passado: as contas `ACTIVE` vão a `NEEDS_REAUTH` (Regra 6, passo 4). */
export interface MarkExpiredJob extends TenantJobData {
  locationId: string;
  grantId: string;
}

/** Aviso de validade (CON-06.2); a Regra 7 garante um por conta, marco e ciclo. */
export interface ExpiryNoticeJob extends TenantJobData {
  locationId: string;
  accountId: string;
  kind: 'EXPIRY_7D' | 'EXPIRY_1D';
}

/** Grant `PENDING` vencido sai com as fotos dos candidatos (CON-01.8). */
export interface PendingGrantCleanupJob extends TenantJobData {
  locationId: string;
  grantId: string;
}

export type SocialAuthJob =
  AvatarJob | TokenRefreshJob | AccountHealthJob | MarkExpiredJob | ExpiryNoticeJob | PendingGrantCleanupJob;

type JobName =
  | typeof AVATAR_JOB
  | typeof TOKEN_REFRESH_JOB
  | typeof ACCOUNT_HEALTH_JOB
  | typeof MARK_EXPIRED_JOB
  | typeof EXPIRY_NOTICE_JOB
  | typeof PENDING_GRANT_CLEANUP_JOB;

const KEEP_FAILED = { age: 7 * 86_400 };

/** Tentativas por job (tabela "Jobs e eventos" do design). */
const OPTIONS: Record<JobName, JobsOptions> = {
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
  [ACCOUNT_HEALTH_JOB]: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 5 * 60_000 },
    removeOnComplete: true,
    removeOnFail: KEEP_FAILED,
  },
  [MARK_EXPIRED_JOB]: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 30_000 },
    removeOnComplete: true,
    removeOnFail: KEEP_FAILED,
  },
  [EXPIRY_NOTICE_JOB]: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 30_000 },
    removeOnComplete: true,
    removeOnFail: KEEP_FAILED,
  },
  [PENDING_GRANT_CLEANUP_JOB]: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 30_000 },
    removeOnComplete: true,
    removeOnFail: KEEP_FAILED,
  },
};

export interface EnqueueOptions {
  /** Sem `:` (lição do Financeiro). */
  jobId: string;
  delay?: number;
}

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

  /** `jobId` sem `:` (a varredura passa `token-refresh-<grantId>-<bucket>`). */
  enqueueTokenRefresh(data: TokenRefreshJob, jobId: string): Promise<void> {
    return this.enqueue(TOKEN_REFRESH_JOB, data, { jobId });
  }

  enqueueAccountHealth(data: AccountHealthJob, opts: EnqueueOptions): Promise<void> {
    return this.enqueue(ACCOUNT_HEALTH_JOB, data, opts);
  }

  enqueueMarkExpired(data: MarkExpiredJob, opts: EnqueueOptions): Promise<void> {
    return this.enqueue(MARK_EXPIRED_JOB, data, opts);
  }

  enqueueExpiryNotice(data: ExpiryNoticeJob, opts: EnqueueOptions): Promise<void> {
    return this.enqueue(EXPIRY_NOTICE_JOB, data, opts);
  }

  enqueuePendingGrantCleanup(data: PendingGrantCleanupJob, opts: EnqueueOptions): Promise<void> {
    return this.enqueue(PENDING_GRANT_CLEANUP_JOB, data, opts);
  }

  private async enqueue(name: JobName, data: SocialAuthJob, opts?: EnqueueOptions): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout ao enfileirar ${name}`)), ENQUEUE_TIMEOUT_MS);
    });
    const queue = {
      add: (jobName: string, payload: SocialAuthJob, jobOpts?: { jobId?: string }) =>
        this.queue.add(jobName, payload, {
          ...OPTIONS[name],
          ...jobOpts,
          ...(opts?.delay ? { delay: opts.delay } : {}),
        }),
    };
    try {
      await Promise.race([
        enqueueForTenant(queue, name, data, opts ? { jobId: opts.jobId } : undefined),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Chave final da foto de uma conta (data-model, `social_accounts.avatar_key`). */
export const accountAvatarKey = (locationId: string, accountId: string) =>
  `locations/${locationId}/social-accounts/${accountId}/avatar`;
