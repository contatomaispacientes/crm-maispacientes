import { Module } from '@nestjs/common';
import { MetricsService } from '../metrics/metrics.service';
import { GoalsProgressService } from './goals-progress.service';

/**
 * Progresso das metas para quem precisa dele (seção 3.5): a rota, o PDF mensal (api e worker) e os
 * alertas. Sem controller nem auditoria: serve nos dois processos.
 */
@Module({
  providers: [GoalsProgressService, MetricsService],
  exports: [GoalsProgressService],
})
export class GoalsProgressModule {}
