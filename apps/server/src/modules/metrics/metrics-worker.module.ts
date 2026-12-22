import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { InsightsRegistry } from '../../integrations/social/insights/insights-registry';
import { StorageModule } from '../../integrations/storage/storage.module';
import { SocialAuthWorkerModule } from '../connections/social-auth-worker.module';
import { HistoryQueue } from '../history/history-queue';
import { HISTORY_SAFE_FETCH_DEPS, HistoryRunner } from '../history/history-runner.service';
import { MetricsCollectService } from './collect.service';
import { METRICS_QUEUE } from './metrics-queue';
import { MetricsProcessor } from './metrics.processor';

/**
 * O que o processo worker faz pelas métricas (spec 04, tarefa 4): consome a fila `metrics` e grava
 * as coletas de post e de conta, e os passos da importação do histórico (spec 15). `InsightsRegistry` é o adapter das redes (falso com `NODE_ENV=test`).
 */
@Module({
  imports: [SocialAuthWorkerModule, StorageModule, BullModule.registerQueue({ name: METRICS_QUEUE })],
  providers: [
    MetricsProcessor,
    MetricsCollectService,
    InsightsRegistry,
    // Spec 15: importação do histórico e detecção diária, na mesma fila e com os mesmos adapters.
    HistoryRunner,
    HistoryQueue,
    { provide: HISTORY_SAFE_FETCH_DEPS, useValue: {} },
  ],
  exports: [InsightsRegistry],
})
export class MetricsWorkerModule {}
