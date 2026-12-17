import {
  ALERT_DEFAULTS,
  type AlertSettings,
  daysInMonth,
  ENGAGEMENT_DROP_DAY,
  ENGAGEMENT_DROP_MIN_POSTS,
  engagementDropOf,
  GOAL_METRICS,
  type GoalMetric,
  goalCurrentFromKpis,
  goalProgress,
  GOALS_BEHIND_DAY,
  isoWeekKey,
  type NotificationData,
  type NotificationKind,
  ratePct,
} from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { MetricsService } from '../metrics/metrics.service';
import { NotificationsService } from '../notifications/notifications.service';
import { addMonths, lastDayOf } from '../reports/report-month';
import { RecipientsService } from '../users/recipients.service';
import type { AlertsCheckJob } from './alerts-queue';

const HOUR_MS = 3_600_000;

/** Destinos que contam como "agendados" (MTA-03.1, seção 3.5). */
const PENDING_STATUSES = ['SCHEDULED', 'QUEUED', 'PUBLISHING', 'RETRYING'] as const;

/** O que a conferência fez (o resultado do job vai para o Redis: só tipos, nada da pessoa). */
export interface AlertsOutcome {
  skipped?: 'LOCATION_INACTIVE';
  notified: NotificationKind[];
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Conferência diária dos alertas de uma sub-conta (spec 13, MTA-03.1 a 03.5), no worker, no contexto
 * do tenant do job (RLS). Sem estado gravado (ADR-029): a repetição é contida pela `dedupe_key` da
 * notificação, com o período (semana ISO local ou mês). Métrica nula não gera alerta.
 */
@Injectable()
export class AlertsService {
  private readonly logger = new Logger(AlertsService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly metrics: MetricsService,
    private readonly notifications: NotificationsService,
    private readonly recipients: RecipientsService,
  ) {}

  async check(job: AlertsCheckJob, now = new Date()): Promise<AlertsOutcome> {
    const { agencyId, locationId, localDate } = job;
    const location = await this.prisma.db.location.findFirst({
      where: { id: locationId, agencyId },
      select: { status: true },
    });
    if (!location || location.status !== 'ACTIVE') return { skipped: 'LOCATION_INACTIVE', notified: [] };

    const settings = await this.settingsOf(locationId);
    const day = Number(localDate.slice(8, 10));
    const month = localDate.slice(0, 7);
    const alerts: { kind: NotificationKind; dedupeKey: string; data: NotificationData }[] = [];

    if (settings.noPostsEnabled && !(await this.hasUpcoming(locationId, now, settings.noPostsDays))) {
      alerts.push({
        kind: 'NO_POSTS_SCHEDULED',
        dedupeKey: `no-posts:${locationId}:${isoWeekKey(localDate)}`,
        data: { days: settings.noPostsDays },
      });
    }
    if (settings.engagementDropEnabled && day === ENGAGEMENT_DROP_DAY) {
      const data = await this.engagementDrop(locationId, month, settings.engagementDropPct);
      if (data) {
        alerts.push({
          kind: 'ENGAGEMENT_DROP',
          dedupeKey: `engagement-drop:${locationId}:${data.month}`,
          data,
        });
      }
    }
    if (settings.goalsBehindEnabled && day === GOALS_BEHIND_DAY) {
      const data = await this.goalsBehind(locationId, localDate);
      if (data) {
        alerts.push({ kind: 'GOALS_BEHIND', dedupeKey: `goals-behind:${locationId}:${month}`, data });
      }
    }
    if (alerts.length === 0) return { notified: [] };

    const recipients = (await this.recipients.approvers(agencyId, locationId)).map((r) => r.userId);
    for (const alert of alerts) {
      await this.notifications.notify({ agencyId, locationId, recipients, ...alert });
    }
    this.logger.log({ msg: 'alerts_notified', locationId, kinds: alerts.map((a) => a.kind) });
    return { notified: alerts.map((a) => a.kind) };
  }

  /** Ajustes da sub-conta ou os padrões (MTA-03.5). */
  private async settingsOf(locationId: string): Promise<AlertSettings> {
    const row = await this.prisma.db.locationAlertSettings.findUnique({
      where: { locationId },
      select: {
        noPostsEnabled: true,
        noPostsDays: true,
        engagementDropEnabled: true,
        engagementDropPct: true,
        goalsBehindEnabled: true,
      },
    });
    return row ?? { ...ALERT_DEFAULTS };
  }

  /** MTA-03.1: algum destino com horário nas próximas N × 24 h (sem apagados nem modelos ocultos). */
  private async hasUpcoming(locationId: string, now: Date, days: number): Promise<boolean> {
    const window = { gte: now, lt: new Date(now.getTime() + days * 24 * HOUR_MS) };
    const found = await this.prisma.db.postTarget.findFirst({
      where: {
        locationId,
        status: { in: [...PENDING_STATUSES] },
        post: { deletedAt: null, isSeriesTemplate: false },
        OR: [{ runAt: window }, { nextAttemptAt: window }],
      },
      select: { id: true },
    });
    return found !== null;
  }

  /**
   * MTA-03.2: taxa do mês que fechou contra a do mês anterior a ele, com ao menos 5 posts em cada,
   * pela mesma conta dos KPIs (overview de cada mês inteiro).
   */
  private async engagementDrop(
    locationId: string,
    currentMonth: string,
    threshold: number,
  ): Promise<NotificationData<'ENGAGEMENT_DROP'> | null> {
    const closed = addMonths(currentMonth, -1);
    const before = addMonths(currentMonth, -2);
    const kpisOf = async (month: string) =>
      (await this.metrics.overview(locationId, { from: `${month}-01`, to: lastDayOf(month) })).kpis;
    const now = await kpisOf(closed);
    const prev = await kpisOf(before);
    const enough = (posts: number | null) => (posts ?? 0) >= ENGAGEMENT_DROP_MIN_POSTS;
    if (!enough(now.posts.value) || !enough(prev.posts.value)) return null;
    if (now.engagementRate.value === null || prev.engagementRate.value === null) return null;
    // Em percentual com 4 casas (como a tela mostra): a comparação com X não sofre ruído de ponto flutuante.
    const rate = ratePct(now.engagementRate.value);
    const previousRate = ratePct(prev.engagementRate.value);
    const drop = engagementDropOf(previousRate, rate);
    if (drop === null || drop < threshold) return null;
    return { month: closed, previousRate, rate, dropPct: Math.min(100, round2(drop)) };
  }

  /** MTA-03.3: metas "Abaixo do ritmo" no mês corrente, com o progresso do cartão (MTA-02.1). */
  private async goalsBehind(
    locationId: string,
    localDate: string,
  ): Promise<NotificationData<'GOALS_BEHIND'> | null> {
    const goals = await this.prisma.db.locationGoal.findMany({
      where: { locationId },
      select: { metric: true, target: true },
    });
    if (goals.length === 0) return null;
    const month = localDate.slice(0, 7);
    const [year, m] = month.split('-').map(Number) as [number, number];
    const { kpis } = await this.metrics.overview(locationId, { from: `${month}-01`, to: localDate });
    const behind = goals
      .map((goal) => {
        const metric = goal.metric as GoalMetric;
        const target = Number(goal.target);
        const current = goalCurrentFromKpis(metric, kpis);
        const { status } = goalProgress({
          metric,
          target,
          current,
          dayOfMonth: Number(localDate.slice(8, 10)),
          daysInMonth: daysInMonth(year, m),
          closed: false,
        });
        return status === 'BEHIND' && current !== null ? { metric, current, target } : null;
      })
      .filter((g) => g !== null)
      .sort((a, b) => GOAL_METRICS.indexOf(a.metric) - GOAL_METRICS.indexOf(b.metric));
    return behind.length > 0 ? { month, goals: behind } : null;
  }
}
