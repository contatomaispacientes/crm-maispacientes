import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { InsightsRegistry } from '../../integrations/social/insights/insights-registry';
import { StorageModule } from '../../integrations/storage/storage.module';
import { SocialAuthWorkerModule } from '../connections/social-auth-worker.module';
import { HISTORY_QUEUE, HistoryQueue } from '../history/history-queue';
import { HISTORY_SAFE_FETCH_DEPS, HistoryRunner } from '../history/history-runner.service';
import { HistoryProcessor } from '../history/history.processor';
import { MetricsCollectService } from './collect.service';
import { METRICS_QUEUE } from './metrics-queue';
import { MetricsProcessor } from './metrics.processor';

/**
 * O que o processo worker faz pelas métricas (spec 04, tarefa 4): consome a fila `metrics` e grava
 * as coletas de post e de conta; e a fila `history` da importação do histórico (spec 15). `InsightsRegistry` é o adapter das redes (falso com `NODE_ENV=test`).
 */
@Module({
  imports: [
    SocialAuthWorkerModule,
    StorageModule,
    BullModule.registerQueue({ name: METRICS_QUEUE }, { name: HISTORY_QUEUE }),
  ],
  providers: [
    MetricsProcessor,
    MetricsCollectService,
    InsightsRegistry,
    // Spec 15: importação do histórico e detecção diária, na fila `history` (concorrência 1 e
    // limitador próprio, HIS-05.5), com os mesmos adapters e a mesma gravação de métricas.
    HistoryProcessor,
    HistoryRunner,
    HistoryQueue,
    { provide: HISTORY_SAFE_FETCH_DEPS, useValue: {} },
  ],
  exports: [InsightsRegistry],
})
export class MetricsWorkerModule {}
