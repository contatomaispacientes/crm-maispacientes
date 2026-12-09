import type { SocialNoticeKind } from '@crmsociais/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { enqueueForTenant, type TenantJobData } from '../../common/tenant/tenant-jobs';

export const MAIL_QUEUE = 'mail';
export const INVITE_EMAIL_JOB = 'invite-email';
export const CONNECTION_NOTICE_JOB = 'connection-notice';
export const INVITE_ACCOUNTS_CONNECTED_JOB = 'invite-accounts-connected';

/** Redis fora não pode deixar a requisição pendurada: o BullMQ espera a conexão voltar. */
const ENQUEUE_TIMEOUT_MS = 3_000;

/** Job da agência (`locationId: null`). Carrega o token em claro, necessário para o link. */
export interface InviteEmailJob extends TenantJobData {
  to: string;
  name: string;
  token: string;
}

/**
 * Aviso de conta (CON-06.2, CON-06.3). Sem destinatários nem token: o worker monta a lista na
 * hora, a partir da sub-conta do payload.
 */
export interface ConnectionNoticeJob extends TenantJobData {
  locationId: string;
  accountId: string;
  kind: SocialNoticeKind;
}

/** Contas conectadas pelo convite do cliente (CON-10.7). Só ids: o worker monta o e-mail na hora. */
export interface InviteAccountsConnectedJob extends TenantJobData {
  locationId: string;
  inviteId: string;
  accountIds: string[];
}

export type MailJob = InviteEmailJob | ConnectionNoticeJob | InviteAccountsConnectedJob;

const withTimeout = async <T>(promise: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout ao enfileirar o e-mail')), ENQUEUE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
};

@Injectable()
export class MailQueue implements OnModuleInit {
  private readonly logger = new Logger(MailQueue.name);

  constructor(@InjectQueue(MAIL_QUEUE) private readonly queue: Queue<MailJob>) {}

  onModuleInit() {
    // Sem ouvinte, o BullMQ despeja o erro de conexão no console.
    this.queue.on('error', (error) => this.logger.warn(`fila de e-mail indisponível: ${error.message}`));
  }

  async enqueueInvite(inviteId: string, data: InviteEmailJob): Promise<void> {
    const queue = {
      add: (name: string, payload: InviteEmailJob, opts?: { jobId?: string }) =>
        this.queue.add(name, payload, {
          ...opts,
          attempts: 5,
          backoff: { type: 'exponential', delay: 30_000 },
          // O payload tem o token: sai do Redis assim que o e-mail vai, ou em 24 h se falhar.
          removeOnComplete: true,
          removeOnFail: { age: 86_400 },
        }),
    };
    await withTimeout(enqueueForTenant(queue, INVITE_EMAIL_JOB, data, { jobId: `invite-email-${inviteId}` }));
  }

  /** `jobId` por conta, marco e ciclo: a Regra 7 já garante um aviso só; isto evita o job em dobro. */
  async enqueueConnectionNotice(data: ConnectionNoticeJob, cycle: number): Promise<void> {
    const queue = {
      add: (name: string, payload: ConnectionNoticeJob, opts?: { jobId?: string }) =>
        this.queue.add(name, payload, {
          ...opts,
          attempts: 5,
          backoff: { type: 'exponential', delay: 30_000 },
          removeOnComplete: { age: 86_400 },
          removeOnFail: { age: 7 * 86_400 },
        }),
    };
    const jobId = `connection-notice-${data.accountId}-${data.kind}-${cycle}`;
    await withTimeout(enqueueForTenant(queue, CONNECTION_NOTICE_JOB, data, { jobId }));
  }

  /** Regra 10: `jobId` pelo grant confirmado, então uma confirmação manda um e-mail só. */
  async enqueueInviteAccountsConnected(data: InviteAccountsConnectedJob, grantId: string): Promise<void> {
    const queue = {
      add: (name: string, payload: InviteAccountsConnectedJob, opts?: { jobId?: string }) =>
        this.queue.add(name, payload, {
          ...opts,
          attempts: 5,
          backoff: { type: 'exponential', delay: 30_000 },
          removeOnComplete: { age: 86_400 },
          removeOnFail: { age: 7 * 86_400 },
        }),
    };
    const jobId = `invite-connected-${grantId}`;
    await withTimeout(enqueueForTenant(queue, INVITE_ACCOUNTS_CONNECTED_JOB, data, { jobId }));
  }
}
