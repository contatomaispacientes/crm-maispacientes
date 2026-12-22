import type { MetricLadderStage } from '@crmsociais/shared';
import type { JobsOptions } from 'bullmq';
import type { TenantJobData } from '../../common/tenant/tenant-jobs';

/** Fila da coleta de métricas (spec 04, 4.5). Quem enfileira é o `metrics-sweep` do scheduler. */
export const METRICS_QUEUE = 'metrics';
export const COLLECT_POST_JOB = 'collect-post';
export const COLLECT_ACCOUNT_JOB = 'collect-account';

/** Coleta de um destino publicado num marco (MET-01.1, MET-01.3). Só ids (MET-NF3). */
export interface CollectPostJob extends TenantJobData {
  locationId: string;
  targetId: string;
  stage: MetricLadderStage;
}

/** Coleta diária de uma conta (MET-02.1). Só ids (MET-NF3). */
export interface CollectAccountJob extends TenantJobData {
  locationId: string;
  accountId: string;
}

export type MetricsJob = CollectPostJob | CollectAccountJob;

/**
 * Sem retry no BullMQ (a escada de espera mora no banco, MET-01.4); concluídos ficam 24 h para
 * deduplicar pelo `jobId`.
 */
export const METRICS_JOB_OPTIONS: JobsOptions = Object.freeze({
  attempts: 1,
  removeOnComplete: { age: 86_400 },
  removeOnFail: { age: 86_400 },
});

/**
 * Um job por destino, marco e tentativa. A tentativa é identificada por `post_metrics.next_attempt_at`
 * (o `crm_system` não lê `failures`): cada falha muda o horário e libera um novo job.
 */
export const collectPostJobId = (targetId: string, stage: MetricLadderStage, nextAttemptAt: Date | null) =>
  `post-metrics-${targetId}-${stage}-${nextAttemptAt?.getTime() ?? 0}`;

/** Um job por conta e hora UTC (`YYYYMMDDHH`). Sem `:` no `jobId`. */
export const collectAccountJobId = (accountId: string, now: Date) =>
  `account-metrics-${accountId}-${now.toISOString().slice(0, 13).replace(/[-T]/g, '')}`;
