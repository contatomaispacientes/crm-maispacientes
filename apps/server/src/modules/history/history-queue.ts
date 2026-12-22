import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { JobsOptions, Queue } from 'bullmq';
import { enqueueForTenant, type TenantJobData } from '../../common/tenant/tenant-jobs';

/**
 * Fila própria da importação do histórico e da detecção diária (spec 15, seção 4.1, HIS-05.5):
 * concorrência 1 e limitador próprio (`HISTORY_QUEUE_RATE`), consumida no worker. Separada da
 * `metrics`, a importação nunca ocupa a vez da coleta nem da publicação; cada job faz poucas
 * chamadas (página de 5 posts, janela de 10 dias), então o limitador por job vale ~por chamada.
 */
export const HISTORY_QUEUE = 'history';
export const HISTORY_PAGE_JOB = 'history-page';
export const HISTORY_ACCOUNT_DAYS_JOB = 'history-account-days';
/** Detecção diária de novos posts nativos (HIS-04), enfileirada pela coleta diária da conta. */
export const HISTORY_DETECT_JOB = 'history-detect';

/** Passos da importação: só ids. O cursor, a fase e os contadores ficam em `history_imports`. */
export interface HistoryJob extends TenantJobData {
  locationId: string;
  importId: string;
}

/**
 * Detecção diária (HIS-04): uma página por job. O `since` fica fixo na rodada; o cursor da rede
 * (não é segredo, seção 4.3), os importados e o mais recente visto passam de um job ao seguinte.
 */
export interface HistoryDetectJob extends TenantJobData {
  locationId: string;
  accountId: string;
  since: string;
  cursor: string | null;
  imported: number;
  latest: string | null;
}

/** Sem retry no BullMQ (a espera mora no banco); concluídos ficam 24 h para deduplicar pelo `jobId`. */
export const HISTORY_JOB_OPTIONS: JobsOptions = Object.freeze({
  attempts: 1,
  removeOnComplete: { age: 86_400 },
  removeOnFail: { age: 86_400 },
});

/** Redis fora não pode deixar a requisição pendurada (mesma regra das outras filas). */
const ENQUEUE_TIMEOUT_MS = 3_000;

/**
 * Um `jobId` por importação e estado gravado, para qualquer passo e para a retomada: o
 * `updated_at` muda a cada página ou janela gravada, então passos diferentes nunca se repetem e a
 * retomada do scheduler (HIS-NF2), que só lê `updated_at`, acha o job pendente da importação e não
 * cria uma segunda sequência. Sem `:` no `jobId`.
 */
export const historyStepJobId = (importId: string, updatedAt: Date) =>
  `history-${importId}-${updatedAt.getTime()}`;

/** Primeira página da detecção: uma por conta e hora UTC (`YYYYMMDDHH`), como a coleta diária. */
export const historyDetectJobId = (accountId: string, now: Date) =>
  `history-detect-${accountId}-${now.toISOString().slice(0, 13).replace(/[-T]/g, '')}`;

export const historyJobOptions = (jobId?: string, delayMs = 0): JobsOptions => ({
  ...HISTORY_JOB_OPTIONS,
  ...(jobId && { jobId }),
  ...(delayMs > 0 && { delay: delayMs }),
});

/** Enfileira na fila `history` com o tenant obrigatório (FND-06.5). */
@Injectable()
export class HistoryQueue {
  constructor(@InjectQueue(HISTORY_QUEUE) private readonly queue: Queue<HistoryJob | HistoryDetectJob>) {}

  async enqueue(
    name: string,
    data: HistoryJob | HistoryDetectJob,
    jobId?: string,
    delayMs = 0,
  ): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout ao enfileirar ${name}`)), ENQUEUE_TIMEOUT_MS);
    });
    const target = {
      add: (jobName: string, payload: HistoryJob | HistoryDetectJob) =>
        this.queue.add(jobName, payload, historyJobOptions(jobId, delayMs)),
    };
    try {
      await Promise.race([enqueueForTenant(target, name, data), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
