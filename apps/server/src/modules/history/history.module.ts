import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { METRICS_QUEUE } from '../metrics/metrics-queue';
import { AgencyHistoryImportsController, HistoryImportsController } from './history-imports.controller';
import { HistoryImportsService } from './history-imports.service';
import { HistoryQueue } from './history-queue';

/** Importação do histórico das redes pela api (spec 15). Os passos rodam no worker (`HistoryRunner`). */
@Module({
  imports: [BullModule.registerQueue({ name: METRICS_QUEUE })],
  controllers: [HistoryImportsController, AgencyHistoryImportsController],
  providers: [HistoryImportsService, HistoryQueue],
})
export class HistoryModule {}
