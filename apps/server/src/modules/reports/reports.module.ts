import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { GoalsProgressModule } from '../goals/goals-progress.module';
import { MetricsService } from '../metrics/metrics.service';
import { ReportSettingsService } from './report-settings.service';
import { REPORTS_QUEUE } from './reports-queue';
import { ReportSettingsController, ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

/**
 * Relatórios na api (spec 07): PDF mensal, configurações do envio e "Enviar agora", que enfileira na
 * fila `reports` (o envio é do worker). Os números vêm do mesmo `MetricsService` das Estatísticas.
 */
@Module({
  imports: [GoalsProgressModule, BullModule.registerQueue({ name: REPORTS_QUEUE })],
  controllers: [ReportsController, ReportSettingsController],
  providers: [ReportsService, ReportSettingsService, MetricsService],
})
export class ReportsModule {}
