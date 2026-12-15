import type { JobsOptions } from 'bullmq';
import type { TenantJobData } from '../../common/tenant/tenant-jobs';

/** Fila do relatório mensal (spec 07, seção 3.6). Enfileiram o `reports-sweep` e o "Enviar agora". */
export const REPORTS_QUEUE = 'reports';
export const MONTHLY_REPORT_JOB = 'monthly';

/**
 * Destinos que já receberam numa execução anterior do job (REL-04.3): a nova tentativa pula esses.
 * Só posições na lista e um resumo dela (nunca os e-mails); lista mudada → resumo diferente → envia a todos.
 */
export interface ReportSentProgress {
  /** 16 primeiros hex do SHA-256 da lista de destinos na ordem salva. */
  digest: string;
  /** Posições (0 a 4) na lista já enviadas. */
  indexes: number[];
}

/** Envio automático do mês anterior (REL-04.2). Só ids e o mês. */
export interface AutoReportJob extends TenantJobData {
  locationId: string;
  /** `AAAA-MM`. */
  month: string;
  kind: 'AUTO';
  sent?: ReportSentProgress;
}

/** "Enviar agora" (REL-04.4): a linha `MANUAL` já foi criada pela api. */
export interface ManualReportJob extends TenantJobData {
  locationId: string;
  month: string;
  kind: 'MANUAL';
  deliveryId: string;
  sent?: ReportSentProgress;
}

export type MonthlyReportJob = AutoReportJob | ManualReportJob;

/** Novas tentativas depois de uma falha (REL-04.3): 1, 5 e 15 min. */
export const REPORT_RETRY_DELAYS_MS = Object.freeze([60_000, 5 * 60_000, 15 * 60_000]);

/** Envio + uma tentativa por espera; esgotadas, a entrega fica `FAILED`. */
export const REPORT_JOB_OPTIONS: JobsOptions = Object.freeze({
  attempts: REPORT_RETRY_DELAYS_MS.length + 1,
  backoff: { type: 'report' },
  removeOnComplete: { age: 7 * 86_400 },
  removeOnFail: { age: 7 * 86_400 },
});

/** Espera antes da tentativa seguinte (`attemptsMade` já conta a que falhou). */
export const reportBackoff = (attemptsMade: number) =>
  REPORT_RETRY_DELAYS_MS[Math.min(Math.max(attemptsMade, 1), REPORT_RETRY_DELAYS_MS.length) - 1]!;

/** Um job automático por sub-conta e mês (REL-04.2). Sem `:` no `jobId`. */
export const autoReportJobId = (locationId: string, month: string) => `report-${locationId}-${month}`;
export const manualReportJobId = (deliveryId: string) => `report-manual-${deliveryId}`;
