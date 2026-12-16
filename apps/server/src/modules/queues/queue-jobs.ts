import type { JobsOptions } from 'bullmq';
import type { TenantJobData } from '../../common/tenant/tenant-jobs';

/** Fila BullMQ do preenchimento das filas evergreen (spec 11, seção 3.4). Quem enfileira é o `queues-sweep`. */
export const QUEUES_QUEUE = 'queues';
export const FILL_QUEUE_JOB = 'fill';
/** Preencher todas as filas de uma sub-conta (o fuso mudou, FIL-03.6). */
export const FILL_LOCATION_QUEUES_JOB = 'fill-location';

/** Preencher os horários que faltam de uma fila (FIL-03.1). Só ids. */
export interface FillQueueJob extends TenantJobData {
  locationId: string;
  queueId: string;
}

/** Preencher as filas da sub-conta (FIL-03.6). Só ids. */
export interface FillLocationQueuesJob extends TenantJobData {
  locationId: string;
}

export type QueuesJobData = FillQueueJob | FillLocationQueuesJob;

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

/** Espera antes da nova tentativa de um preenchimento que falhou depois de uma mudança. */
export const FILL_RETRY_DELAY_MS = 60_000;

/** Um job por fila e dia UTC (`YYYY-MM-DD`): o horizonte anda um dia. Sem `:` no `jobId`. */
export const fillQueueJobId = (queueId: string, day: string) => `queue-${queueId}-${day}`;

/**
 * Nova tentativa do preenchimento de uma fila depois de uma mudança (a do dia já pode ter rodado):
 * uma por fila e minuto.
 */
export const fillRetryJobId = (queueId: string, now: Date) =>
  `queue-${queueId}-retry-${Math.floor(now.getTime() / 60_000)}`;

/** O fuso da sub-conta mudou: um job por mudança. */
export const fillLocationJobId = (locationId: string, now: Date) =>
  `location-${locationId}-tz-${now.getTime()}`;
