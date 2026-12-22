import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { JobsOptions, Queue } from 'bullmq';
import { enqueueForTenant, type TenantJobData } from '../../common/tenant/tenant-jobs';
import { METRICS_JOB_OPTIONS, METRICS_QUEUE } from '../metrics/metrics-queue';

/**
 * Jobs da importação do histórico (spec 15, seção 4.1), na fila `metrics`: a mesma limitação de
 * saída da coleta (HIS-05.5). O payload traz só ids: o cursor e os contadores ficam em
 * `history_imports`, e a retomada (HIS-NF2) continua dali.
 */
export const HISTORY_PAGE_JOB = 'history-page';
export const HISTORY_ACCOUNT_DAYS_JOB = 'history-account-days';

export interface HistoryJob extends TenantJobData {
  locationId: string;
  importId: string;
}

/**
 * Prioridade da importação na fila `metrics` (HIS-05.5): no BullMQ, job sem prioridade passa na
 * frente de qualquer job priorizado, então a coleta (sem prioridade) nunca espera a importação. A
 * publicação tem fila própria.
 */
export const HISTORY_JOB_PRIORITY = 10;

/** Redis fora não pode deixar a requisição pendurada (mesma regra das outras filas). */
const ENQUEUE_TIMEOUT_MS = 3_000;

/**
 * Um job por passo: o `updated_at` da importação muda a cada página gravada, então o `jobId`
 * nunca se repete entre passos e nunca duplica o mesmo passo. Sem `:` no `jobId`.
 */
export const historyStepJobId = (name: string, importId: string, updatedAt: Date) =>
  `${name}-${importId}-${updatedAt.getTime()}`;

/** Retomada pelo scheduler (HIS-NF2): outro prefixo, para não bater no job perdido (que fica 24 h). */
export const historyResumeJobId = (importId: string, updatedAt: Date) =>
  `history-resume-${importId}-${updatedAt.getTime()}`;

export const historyJobOptions = (jobId: string, delayMs = 0): JobsOptions => ({
  ...METRICS_JOB_OPTIONS,
  priority: HISTORY_JOB_PRIORITY,
  jobId,
  ...(delayMs > 0 && { delay: delayMs }),
});

/** Enfileira os passos da importação com o tenant obrigatório (FND-06.5). */
@Injectable()
export class HistoryQueue {
  constructor(@InjectQueue(METRICS_QUEUE) private readonly queue: Queue<HistoryJob>) {}

  async enqueue(name: string, data: HistoryJob, jobId: string, delayMs = 0): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout ao enfileirar ${name}`)), ENQUEUE_TIMEOUT_MS);
    });
    const target = {
      add: (jobName: string, payload: HistoryJob) =>
        this.queue.add(jobName, payload, historyJobOptions(jobId, delayMs)),
    };
    try {
      await Promise.race([enqueueForTenant(target, name, data), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
