import { REPORT_MAX_RECIPIENTS, ReportMonth, UuidSchema } from '@crmsociais/shared';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { z } from 'zod';
import { processInTenant } from '../../common/tenant/tenant-jobs';
import { type DeliveryOutcome, ReportDeliveryService } from './report-delivery.service';
import {
  MONTHLY_REPORT_JOB,
  type MonthlyReportJob,
  REPORTS_QUEUE,
  type ReportSentProgress,
  reportBackoff,
} from './reports-queue';

/** Progresso do envio gravado no job (REL-04.3): só posições e o resumo da lista, nunca e-mails. */
const SentProgressSchema = z.strictObject({
  digest: z.string().regex(/^[0-9a-f]{16}$/),
  indexes: z
    .array(
      z
        .int()
        .min(0)
        .max(REPORT_MAX_RECIPIENTS - 1),
    )
    .max(REPORT_MAX_RECIPIENTS),
});

/** Payload só com ids e o mês. `strictObject`: um campo a mais (um e-mail) é recusado. */
export const MonthlyReportJobSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    agencyId: UuidSchema,
    locationId: UuidSchema,
    month: ReportMonth,
    kind: z.literal('AUTO'),
    sent: SentProgressSchema.optional(),
  }),
  z.strictObject({
    agencyId: UuidSchema,
    locationId: UuidSchema,
    month: ReportMonth,
    kind: z.literal('MANUAL'),
    deliveryId: UuidSchema,
    sent: SentProgressSchema.optional(),
  }),
]);

/**
 * Consumidor da fila `reports` (processo worker, REL-04.2–04.4): no contexto do tenant do job, gera o
 * PDF e envia aos destinos. Falha → nova tentativa após 1, 5 e 15 min; esgotadas, `FAILED`.
 */
@Processor(REPORTS_QUEUE, {
  settings: { backoffStrategy: (attemptsMade: number) => reportBackoff(attemptsMade) },
})
export class ReportsProcessor extends WorkerHost {
  private readonly logger = new Logger('ReportsProcessor');

  constructor(private readonly delivery: ReportDeliveryService) {
    super();
  }

  process(job: Job<MonthlyReportJob>): Promise<DeliveryOutcome> {
    return processInTenant(job, () => {
      if (job.name !== MONTHLY_REPORT_JOB) {
        return Promise.reject(new Error(`job de relatório desconhecido: ${job.name}`));
      }
      const data = MonthlyReportJobSchema.parse(job.data);
      const number = job.attemptsMade + 1;
      return this.delivery.deliver(data, {
        number,
        last: number >= (job.opts.attempts ?? 1),
        // Gravado no Redis a cada destino enviado: a nova tentativa (ou o job retomado depois de um
        // reinício) não reenvia a quem já recebeu.
        recordSent: async (sent: ReportSentProgress) => {
          await job.updateData({ ...job.data, sent });
        },
      });
    });
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<MonthlyReportJob> | undefined, error: Error) {
    this.logger.warn({
      msg: 'report_job_failed',
      jobId: job?.id,
      locationId: job?.data.locationId,
      attemptsMade: job?.attemptsMade,
      error: error.name,
    });
  }

  @OnWorkerEvent('error')
  onError(error: Error) {
    this.logger.warn(`worker de relatórios: ${error.message}`);
  }
}
