import type { JobsOptions } from 'bullmq';
import type { TenantJobData } from '../../common/tenant/tenant-jobs';

/** Fila dos alertas (spec 13, seção 3.5). Enfileira o `alerts-sweep`; consome o worker. */
export const ALERTS_QUEUE = 'alerts';
export const ALERTS_CHECK_JOB = 'alerts-check';

/** Conferência diária dos alertas de uma sub-conta a partir das 09:00 locais (MTA-03.1 a 03.3). Só ids e o dia. */
export interface AlertsCheckJob extends TenantJobData {
  locationId: string;
  /** Dia local (`AAAA-MM-DD`) da varredura, no fuso da sub-conta. */
  localDate: string;
}

export const ALERTS_JOB_OPTIONS: JobsOptions = Object.freeze({
  attempts: 3,
  backoff: { type: 'exponential', delay: 60_000 },
  // O `jobId` por sub-conta e dia segura a repetição enquanto o job existe (MTA-NF2): a varredura
  // enfileira de hora em hora das 09:00 ao fim do dia local, e 2 dias cobrem esse resto do dia com
  // folga. Depois disso, a `dedupe_key` da notificação.
  removeOnComplete: { age: 2 * 86_400 },
  removeOnFail: { age: 7 * 86_400 },
});

/** Um job por sub-conta e dia local. Sem `:` no `jobId`. */
export const alertsJobId = (locationId: string, localDate: string) => `alerts-${locationId}-${localDate}`;
