import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { GoalsProgressModule } from '../goals/goals-progress.module';
import { MetricsService } from '../metrics/metrics.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { ALERTS_QUEUE } from './alerts-queue';
import { AlertsProcessor } from './alerts.processor';
import { AlertsService } from './alerts.service';

/**
 * O que o processo worker faz pelos alertas (spec 13, seção 3.5): consome a fila `alerts`, confere os
 * três alertas da sub-conta e notifica no sino e por e-mail (`NotificationsService`).
 */
@Module({
  imports: [NotificationsModule, GoalsProgressModule, BullModule.registerQueue({ name: ALERTS_QUEUE })],
  providers: [AlertsProcessor, AlertsService, MetricsService],
})
export class AlertsWorkerModule {}
