import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { InsightsRegistry } from '../../integrations/social/insights/insights-registry';
import { SocialAuthWorkerModule } from '../connections/social-auth-worker.module';
import { MetricsCollectService } from './collect.service';
import { METRICS_QUEUE } from './metrics-queue';
import { MetricsProcessor } from './metrics.processor';

/**
 * O que o processo worker faz pelas métricas (spec 04, tarefa 4): consome a fila `metrics` e grava
 * as coletas de post e de conta. `InsightsRegistry` é o adapter das redes (falso com `NODE_ENV=test`).
 */
@Module({
  imports: [SocialAuthWorkerModule, BullModule.registerQueue({ name: METRICS_QUEUE })],
  providers: [MetricsProcessor, MetricsCollectService, InsightsRegistry],
  exports: [InsightsRegistry],
})
export class MetricsWorkerModule {}
