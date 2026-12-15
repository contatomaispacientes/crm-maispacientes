import { Module } from '@nestjs/common';
import { MetricsService } from '../metrics/metrics.service';
import { AgencyOverviewController } from './agency-overview.controller';
import { AgencyOverviewService } from './agency-overview.service';

/** Visão da agência (spec 07, tarefa 3): lê as estatísticas de cada sub-conta com o `MetricsService`. */
@Module({
  controllers: [AgencyOverviewController],
  providers: [AgencyOverviewService, MetricsService],
})
export class AgencyOverviewModule {}
