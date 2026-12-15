import type { JobsOptions } from 'bullmq';
import type { TenantJobData } from '../../common/tenant/tenant-jobs';

/** Fila da extensão das séries (spec 06, seção 3.4). Quem enfileira é o `series-sweep` do scheduler. */
export const SERIES_QUEUE = 'series';
export const MATERIALIZE_SERIES_JOB = 'materialize';

/** Materializar as ocorrências que faltam de uma série (LOP-02.2). Só ids. */
export interface MaterializeSeriesJob extends TenantJobData {
  locationId: string;
  seriesId: string;
}

/**
 * Poucas tentativas (a próxima varredura horária tenta de novo); concluídos ficam 24 h para
 * deduplicar pelo `jobId`.
 */
export const SERIES_JOB_OPTIONS: JobsOptions = Object.freeze({
  attempts: 3,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: { age: 86_400 },
  removeOnFail: { age: 86_400 },
});

/** Um job por série e horizonte já materializado (`YYYY-MM-DD`). Sem `:` no `jobId`. */
export const materializeSeriesJobId = (seriesId: string, materializedUntil: string) =>
  `series-${seriesId}-${materializedUntil}`;
