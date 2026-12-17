import {
  ALERT_DEFAULTS,
  type AlertSettings,
  ENGAGEMENT_DROP_DAY,
  ENGAGEMENT_DROP_MIN_POSTS,
  engagementDropOf,
  fromZonedParts,
  GOALS_BEHIND_DAY,
  isoWeekKey,
  localDate as localDateOf,
  type NotificationData,
  type NotificationKind,
  ratePct,
} from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { GoalsProgressService, progressOf } from '../goals/goals-progress.service';
import { MetricsService } from '../metrics/metrics.service';
import { NotificationsService } from '../notifications/notifications.service';
import { addMonths, lastDayOf, monthRange } from '../reports/report-month';
import { RecipientsService } from '../users/recipients.service';
import type { AlertsCheckJob } from './alerts-queue';

const HOUR_MS = 3_600_000;

/**
 * Status considerados (MTA-03.1, seção 3.5). Na prática contam os `SCHEDULED` e os `RETRYING`: a
 * janela começa agora, e `QUEUED`/`PUBLISHING` já têm o horário vencido.
 */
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
    private readonly goals: GoalsProgressService,
    private readonly notifications: NotificationsService,
    private readonly recipients: RecipientsService,
  ) {}

  async check(job: AlertsCheckJob, now = new Date()): Promise<AlertsOutcome> {
    const { agencyId, locationId, localDate } = job;
    const location = await this.prisma.db.location.findFirst({
      where: { id: locationId, agencyId },
      select: { status: true, timezone: true },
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
      const data = await this.goalsBehind(locationId, localDate, location.timezone, now);
      if (data) {
        alerts.push({ kind: 'GOALS_BEHIND', dedupeKey: `goals-behind:${locationId}:${month}`, data });
      }
    }
    if (alerts.length === 0) return { notified: [] };

    const recipients = (await this.recipients.approvers(agencyId, locationId)).map((r) => r.userId);
    // Propaga a falha: o job falha e a nova tentativa notifica de novo; a `dedupe_key` segura quem
    // já recebeu (sem isso, o `jobId` do dia impediria outro job e o alerta do mês se perderia).
    for (const alert of alerts) {
      await this.notifications.notifyOrThrow({ agencyId, locationId, recipients, ...alert });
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
   * MTA-03.2 (dia 8): taxa do mês que fechou (o anterior ao mês do job, não "ontem") contra a do mês anterior a ele, com ao menos 5 posts em cada,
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

  /**
   * MTA-03.3: metas "Abaixo do ritmo" no mês do job, pelo mesmo cálculo do cartão (`progressOf`,
   * MTA-02.1). O relógio é o do dia local do job: uma nova tentativa depois da meia-noite avalia
   * o mesmo dia (fim dele), não o seguinte.
   */
  private async goalsBehind(
    locationId: string,
    jobDate: string,
    timezone: string,
    now: Date,
  ): Promise<NotificationData<'GOALS_BEHIND'> | null> {
    const goals = await this.goals.goalsOf(locationId);
    if (goals.length === 0) return null;
    const month = jobDate.slice(0, 7);
    const asOf = localDateOf(now, timezone) === jobDate ? now : endOfLocalDay(jobDate, timezone);
    const overview = await this.metrics.overview(locationId, monthRange(month, asOf, timezone));
    const behind = progressOf(month, asOf, timezone, goals, overview)
      .goals.filter((g) => g.status === 'BEHIND' && g.current !== null)
      .map((g) => ({ metric: g.metric, current: g.current!, target: g.target }));
    return behind.length > 0 ? { month, goals: behind } : null;
  }
}

/** 23:59 do dia local `AAAA-MM-DD` no fuso. */
function endOfLocalDay(date: string, timezone: string): Date {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return fromZonedParts({ year, month, day, hour: 23, minute: 59 }, timezone);
}
