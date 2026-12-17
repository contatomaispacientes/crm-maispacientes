import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { MailModule } from '../../integrations/mail/mail.module';
import { AuditService } from '../audit/audit.service';
import { GoalsProgressModule } from '../goals/goals-progress.module';
import { MetricsService } from '../metrics/metrics.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { RecipientsService } from '../users/recipients.service';
import { ReportDeliveryService } from './report-delivery.service';
import { REPORTS_QUEUE } from './reports-queue';
import { ReportsProcessor } from './reports.processor';
import { ReportsService } from './reports.service';

/**
 * O que o processo worker faz pelos relatórios (spec 07, seção 3.6): consome a fila `reports`, gera o
 * PDF do mês e envia por e-mail aos destinos da sub-conta.
 */
@Module({
  imports: [
    MailModule,
    NotificationsModule,
    GoalsProgressModule,
    BullModule.registerQueue({ name: REPORTS_QUEUE }),
  ],
  providers: [
    ReportsProcessor,
    ReportDeliveryService,
    ReportsService,
    MetricsService,
    AuditService,
    RecipientsService,
  ],
})
export class ReportsWorkerModule {}
