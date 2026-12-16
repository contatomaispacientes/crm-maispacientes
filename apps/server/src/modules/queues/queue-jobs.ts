import type { JobsOptions } from 'bullmq';
import type { TenantJobData } from '../../common/tenant/tenant-jobs';

/** Fila BullMQ do preenchimento das filas evergreen (spec 11, seção 3.4). Quem enfileira é o `queues-sweep`. */
export const QUEUES_QUEUE = 'queues';
export const FILL_QUEUE_JOB = 'fill';

/** Preencher os horários que faltam de uma fila (FIL-03.1). Só ids. */
export interface FillQueueJob extends TenantJobData {
  locationId: string;
  queueId: string;
}

/**
 * Poucas tentativas (a próxima varredura tenta de novo); concluídos ficam 48 h para deduplicar pelo
 * `jobId` do dia.
 */
export const QUEUES_JOB_OPTIONS: JobsOptions = Object.freeze({
  attempts: 3,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: { age: 2 * 86_400 },
  removeOnFail: { age: 2 * 86_400 },
});

/** Um job por fila e dia UTC (`YYYY-MM-DD`): o horizonte anda um dia. Sem `:` no `jobId`. */
export const fillQueueJobId = (queueId: string, day: string) => `queue-${queueId}-${day}`;
