import type { ReportSettingsInput, ReportSettingsResponse } from '@crmsociais/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { enqueueForTenant } from '../../common/tenant/tenant-jobs';
import { tenantContext } from '../../common/tenant/tenant-context';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { validationError } from '../posts/posts.errors';
import { isReportableMonth, monthOf, monthValue } from './report-month';
import { reportNoRecipients } from './reports.errors';
import {
  MONTHLY_REPORT_JOB,
  type ManualReportJob,
  manualReportJobId,
  REPORT_JOB_OPTIONS,
  REPORTS_QUEUE,
} from './reports-queue';

/**
 * Configurações do envio mensal e "Enviar agora" (spec 07, seção 3.6). Os e-mails de destino ficam
 * só na tabela: não vão para a auditoria nem para os logs (REL-04.6).
 */
@Injectable()
export class ReportSettingsService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
    @InjectQueue(REPORTS_QUEUE) private readonly queue: Queue<ManualReportJob>,
  ) {}

  /** REL-04.5 */
  get(locationId: string): Promise<ReportSettingsResponse> {
    return this.prisma.tenantTransaction((tx) => this.read(tx, locationId));
  }

  /** REL-04.1 */
  update(locationId: string, body: ReportSettingsInput): Promise<ReportSettingsResponse> {
    const { userId } = tenantContext.get();
    return this.prisma.tenantTransaction(async (tx) => {
      const before = await tx.reportSettings.findUnique({ where: { locationId }, select: { enabled: true } });
      const data = { enabled: body.enabled, recipients: body.recipients, updatedBy: userId! };
      await tx.reportSettings.upsert({
        where: { locationId },
        create: { locationId, ...data },
        update: data,
      });
      await this.audit.record(
        {
          action: 'report.settings_updated',
          entity: 'report_settings',
          entityId: locationId,
          data: {
            before: before ? { enabled: before.enabled } : null,
            after: { enabled: body.enabled, recipientsCount: body.recipients.length },
          },
        },
        tx,
      );
      return this.read(tx, locationId);
    });
  }

  /** REL-04.4: cria a entrega `MANUAL` e enfileira; não mexe no automático. */
  async sendNow(locationId: string, month: string, now = new Date()): Promise<{ deliveryId: string }> {
    const { agencyId, userId } = tenantContext.get();
    const deliveryId = await this.prisma.tenantTransaction(async (tx) => {
      const location = await tx.location.findFirstOrThrow({
        where: { id: locationId },
        select: { timezone: true },
      });
      if (!isReportableMonth(month, now, location.timezone)) {
        throw validationError('Escolha o mês corrente ou um dos 12 anteriores', [
          { path: 'month', message: 'Mês fora do período do relatório' },
        ]);
      }
      const settings = await tx.reportSettings.findUnique({
        where: { locationId },
        select: { recipients: true },
      });
      const recipients = settings?.recipients.length ?? 0;
      if (recipients === 0) throw reportNoRecipients();
      const row = await tx.reportDelivery.create({
        data: {
          locationId,
          month: monthValue(month),
          kind: 'MANUAL',
          status: 'PENDING',
          recipientsCount: recipients,
          requestedBy: userId ?? null,
        },
        select: { id: true },
      });
      return row.id;
    });
    const job: ManualReportJob = { agencyId: agencyId!, locationId, month, kind: 'MANUAL', deliveryId };
    try {
      await enqueueForTenant(
        { add: (name, data, opts) => this.queue.add(name, data, { ...REPORT_JOB_OPTIONS, ...opts }) },
        MONTHLY_REPORT_JOB,
        job,
        { jobId: manualReportJobId(deliveryId) },
      );
    } catch (error) {
      // Sem o job, a linha não ficaria pendente para sempre: aparece como falha no último envio.
      await this.prisma.db.reportDelivery.update({
        where: { id: deliveryId },
        data: { status: 'FAILED', failedAt: new Date() },
      });
      throw error;
    }
    return { deliveryId };
  }

  private async read(tx: TenantTx, locationId: string): Promise<ReportSettingsResponse> {
    const settings = await tx.reportSettings.findUnique({
      where: { locationId },
      select: { enabled: true, recipients: true },
    });
    const last = await tx.reportDelivery.findFirst({
      where: { locationId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { month: true, kind: true, status: true, sentAt: true, failedAt: true },
    });
    return {
      enabled: settings?.enabled ?? false,
      recipients: settings?.recipients ?? [],
      lastDelivery: last
        ? {
            month: monthOf(last.month),
            kind: last.kind,
            status: last.status,
            sentAt: last.sentAt?.toISOString() ?? null,
            failedAt: last.failedAt?.toISOString() ?? null,
          }
        : null,
    };
  }
}
