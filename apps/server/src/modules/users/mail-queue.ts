import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { enqueueForTenant, type TenantJobData } from '../../common/tenant/tenant-jobs';

export const MAIL_QUEUE = 'mail';
export const INVITE_EMAIL_JOB = 'invite-email';

/** Redis fora não pode deixar a requisição pendurada: o BullMQ espera a conexão voltar. */
const ENQUEUE_TIMEOUT_MS = 3_000;

/** Job da agência (`locationId: null`). Carrega o token em claro, necessário para o link. */
export interface InviteEmailJob extends TenantJobData {
  to: string;
  name: string;
  token: string;
}

@Injectable()
export class MailQueue implements OnModuleInit {
  private readonly logger = new Logger(MailQueue.name);

  constructor(@InjectQueue(MAIL_QUEUE) private readonly queue: Queue<InviteEmailJob>) {}

  onModuleInit() {
    // Sem ouvinte, o BullMQ despeja o erro de conexão no console.
    this.queue.on('error', (error) => this.logger.warn(`fila de e-mail indisponível: ${error.message}`));
  }

  async enqueueInvite(inviteId: string, data: InviteEmailJob): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout ao enfileirar o e-mail')), ENQUEUE_TIMEOUT_MS);
    });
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
    try {
      await Promise.race([
        enqueueForTenant(queue, INVITE_EMAIL_JOB, data, { jobId: `invite-email-${inviteId}` }),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
