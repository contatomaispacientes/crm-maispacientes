import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { tenantContext } from '../../common/tenant/tenant-context';
import { MailAdapter } from '../../integrations/mail/mail.adapter';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RecipientsService } from '../users/recipients.service';
import { monthlyReportEmail } from './report-email';
import { monthValue } from './report-month';
import { REPORT_RETRY_DELAYS_MS, type MonthlyReportJob, type ReportSentProgress } from './reports-queue';
import { ReportsService } from './reports.service';

export type DeliveryOutcome = 'SENT' | 'ALREADY_DONE' | 'SKIPPED' | 'FAILED';

/** Tentativa do job: `number` começa em 1; `last` = esgotou as novas tentativas (REL-04.3). */
export interface DeliveryAttempt {
  number: number;
  last: boolean;
  /** Grava no job os destinos já enviados (REL-04.3); sem ele, nada é lembrado entre tentativas. */
  recordSent?: (sent: ReportSentProgress) => Promise<void>;
}

/** Resumo da lista de destinos (ordem incluída): o progresso só vale para a mesma lista. */
export const recipientsDigest = (recipients: readonly string[]) =>
  createHash('sha256').update(recipients.join('\n')).digest('hex').slice(0, 16);

/** Gerar o PDF e mandar os e-mails cabe aqui com folga (REL-03.4: até 10 s para o PDF). */
const LOCK_TX = { maxWait: 10_000, timeout: 120_000 } as const;

const domainOf = (email: string) => email.slice(email.lastIndexOf('@') + 1);

/**
 * Entrega do relatório mensal (worker, seção 3.6). Roda no contexto do tenant do job, sob RLS.
 * Uma vez por sub-conta e mês no automático (REL-04.2): o único parcial `AUTO` impede a segunda linha,
 * e a linha travada (`FOR UPDATE`) durante o envio faz um segundo worker esperar e sair sem enviar.
 */
@Injectable()
export class ReportDeliveryService {
  private readonly logger = new Logger(ReportDeliveryService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly reports: ReportsService,
    private readonly mail: MailAdapter,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly recipients: RecipientsService,
  ) {}

  async deliver(job: MonthlyReportJob, attempt: DeliveryAttempt, now = new Date()): Promise<DeliveryOutcome> {
    const { locationId, month } = job;
    const deliveryId = job.kind === 'AUTO' ? await this.autoDelivery(locationId, month) : job.deliveryId;

    let failure: unknown;
    /** A linha foi a `FAILED` nesta execução (sem destinos ou tentativas esgotadas). */
    let failedNow = false;
    const outcome = await this.prisma.tenantTransaction(async (tx): Promise<DeliveryOutcome> => {
      const [row] = await tx.$queryRaw<Array<{ status: string; kind: string }>>`
        SELECT status::text AS status, kind::text AS kind FROM report_deliveries
        WHERE id = ${deliveryId}::uuid AND location_id = ${locationId}::uuid
        FOR UPDATE`;
      // Outro worker já enviou (ou registrou a falha) enquanto este esperava a trava.
      if (!row) return 'SKIPPED';
      if (row.status !== 'PENDING') return 'ALREADY_DONE';

      const settings = await tx.reportSettings.findUnique({
        where: { locationId },
        select: { enabled: true, recipients: true },
      });
      if (job.kind === 'AUTO' && !settings?.enabled) {
        // Desligado depois de enfileirar: nada a enviar, e a linha não fica pendurada.
        await tx.reportDelivery.delete({ where: { id: deliveryId } });
        return 'SKIPPED';
      }
      const recipients = settings?.recipients ?? [];
      const audit = { entity: 'report_delivery', entityId: deliveryId, system: true } as const;
      if (recipients.length === 0) {
        await tx.reportDelivery.update({
          where: { id: deliveryId },
          data: { status: 'FAILED', failedAt: now, recipientsCount: 0 },
        });
        failedNow = true;
        await this.audit.record(
          { ...audit, action: 'report.failed', data: { month, kind: job.kind, recipientsCount: 0 } },
          tx,
        );
        return 'FAILED';
      }

      // REL-04.3: a nova tentativa pula quem já recebeu, se a lista não mudou desde então.
      const digest = recipientsDigest(recipients);
      const done = new Set(job.sent?.digest === digest ? job.sent.indexes : []);
      try {
        const report = await this.reports.build(locationId, month, now);
        for (const [index, to] of recipients.entries()) {
          if (done.has(index)) continue;
          await this.mail
            .send(monthlyReportEmail(to, report.data, report.pdf, report.fileName))
            .catch((error: unknown) => {
              // REL-04.6: só ids e o domínio do destino.
              this.logger.warn({ msg: 'report_mail_failed', deliveryId, locationId, domain: domainOf(to) });
              throw error;
            });
          done.add(index);
          await attempt.recordSent?.({ digest, indexes: [...done].sort((a, b) => a - b) });
        }
      } catch (error) {
        failure = error;
        const data = attempt.last
          ? { status: 'FAILED' as const, failedAt: now, attempts: REPORT_RETRY_DELAYS_MS.length }
          : { attempts: Math.min(attempt.number, REPORT_RETRY_DELAYS_MS.length) };
        await tx.reportDelivery.update({
          where: { id: deliveryId },
          data: { ...data, recipientsCount: recipients.length },
        });
        if (attempt.last) {
          failedNow = true;
          await this.audit.record(
            {
              ...audit,
              action: 'report.failed',
              data: { month, kind: job.kind, recipientsCount: recipients.length },
            },
            tx,
          );
        }
        return 'FAILED';
      }

      await tx.reportDelivery.update({
        where: { id: deliveryId },
        data: { status: 'SENT', sentAt: new Date(), recipientsCount: recipients.length },
      });
      await this.audit.record(
        {
          ...audit,
          action: 'report.sent',
          data: { month, kind: job.kind, recipientsCount: recipients.length },
        },
        tx,
      );
      return 'SENT';
    }, LOCK_TX);

    // Spec 09 (NOT-03.2): depois do commit, o automático que terminou em `FAILED` vai ao sino (e ao
    // e-mail de Relatórios) de quem gerencia relatórios; uma vez por envio.
    if (failedNow && job.kind === 'AUTO') await this.notifyFailed(locationId, deliveryId, month);

    // A falha ficou registrada (a transação fez commit); o BullMQ agenda a nova tentativa.
    if (failure !== undefined) throw failure instanceof Error ? failure : new Error(String(failure));
    this.logger.log({ msg: 'report_delivery', deliveryId, locationId, month, kind: job.kind, outcome });
    return outcome;
  }

  private async notifyFailed(locationId: string, deliveryId: string, month: string): Promise<void> {
    try {
      const { agencyId } = tenantContext.get();
      if (!agencyId) throw new Error('relatório sem agência no contexto');
      const recipients = await this.recipients.approvers(agencyId, locationId);
      await this.notifications.notify({
        agencyId,
        locationId,
        kind: 'REPORT_FAILED',
        recipients: recipients.map((r) => r.userId),
        dedupeKey: `report-failed:${deliveryId}`,
        data: { deliveryId, month },
      });
    } catch (error) {
      this.logger.warn({
        msg: 'report_failed_notify_error',
        deliveryId,
        locationId,
        error: error instanceof Error ? error.name : 'unknown',
      });
    }
  }

  /** A linha `AUTO` do mês: cria se não existe; a segunda criação esbarra no único parcial. */
  private async autoDelivery(locationId: string, month: string): Promise<string> {
    const value = monthValue(month);
    await this.prisma.db.reportDelivery.createMany({
      data: [{ locationId, month: value, kind: 'AUTO', status: 'PENDING', recipientsCount: 0 }],
      skipDuplicates: true,
    });
    const row = await this.prisma.db.reportDelivery.findFirstOrThrow({
      where: { locationId, month: value, kind: 'AUTO' },
      select: { id: true },
    });
    return row.id;
  }
}
