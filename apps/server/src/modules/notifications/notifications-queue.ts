import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { JobsOptions, Queue } from 'bullmq';
import { enqueueForTenant, type TenantJobData } from '../../common/tenant/tenant-jobs';

/** Fila própria das notificações (spec 09, 3.4): e-mail de um evento e limpeza de 90 dias. */
export const NOTIFICATIONS_QUEUE = 'notifications';
export const NOTIFICATION_EMAIL_JOB = 'notification-email';
export const NOTIFICATIONS_CLEANUP_JOB = 'notifications-cleanup';

/** Redis fora não pode deixar a ação pendurada (NOT-NF2). */
const ENQUEUE_TIMEOUT_MS = 3_000;

/** E-mail de uma notificação (NOT-04). Só ids: o worker lê a notificação e a pessoa na hora. */
export interface NotificationEmailJob extends TenantJobData {
  locationId: string;
  notificationId: string;
}

/** Limpeza das notificações com mais de 90 dias de uma agência (NOT-01.7). Job da agência. */
export interface NotificationsCleanupJob extends TenantJobData {
  locationId: null;
}

export type NotificationsJob = NotificationEmailJob | NotificationsCleanupJob;

const EMAIL_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: { age: 86_400 },
  removeOnFail: { age: 7 * 86_400 },
};

const CLEANUP_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 60_000 },
  removeOnComplete: { age: 2 * 86_400 },
  removeOnFail: { age: 7 * 86_400 },
};

/** `jobId` da limpeza por agência e dia: o scheduler repetido no mesmo dia não duplica o job. */
export const cleanupJobId = (agencyId: string, day: string) => `notifications-cleanup-${agencyId}-${day}`;

const withTimeout = async <T>(promise: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout ao enfileirar a notificação')), ENQUEUE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
};

@Injectable()
export class NotificationsQueue implements OnModuleInit {
  private readonly logger = new Logger(NotificationsQueue.name);

  constructor(@InjectQueue(NOTIFICATIONS_QUEUE) private readonly queue: Queue<NotificationsJob>) {}

  onModuleInit() {
    // Sem ouvinte, o BullMQ despeja o erro de conexão no console.
    this.queue.on('error', (error) =>
      this.logger.warn(`fila de notificações indisponível: ${error.message}`),
    );
  }

  /** NOT-04.3: `jobId` = id da notificação; o mesmo evento repetido não gera um segundo e-mail. */
  async enqueueEmail(data: NotificationEmailJob): Promise<void> {
    const queue = {
      add: (name: string, payload: NotificationEmailJob, opts?: { jobId?: string }) =>
        this.queue.add(name, payload, { ...EMAIL_OPTIONS, ...opts }),
    };
    await withTimeout(enqueueForTenant(queue, NOTIFICATION_EMAIL_JOB, data, { jobId: data.notificationId }));
  }

  async enqueueCleanup(agencyId: string, day: string): Promise<void> {
    const queue = {
      add: (name: string, payload: NotificationsCleanupJob, opts?: { jobId?: string }) =>
        this.queue.add(name, payload, { ...CLEANUP_OPTIONS, ...opts }),
    };
    await withTimeout(
      enqueueForTenant(
        queue,
        NOTIFICATIONS_CLEANUP_JOB,
        { agencyId, locationId: null },
        { jobId: cleanupJobId(agencyId, day) },
      ),
    );
  }
}
