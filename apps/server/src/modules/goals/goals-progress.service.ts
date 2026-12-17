import {
  daysInMonth,
  GOAL_METRICS,
  goalCurrentFromKpis,
  type GoalMetric,
  goalProgress,
  GOALS_MAX_MONTHS_BACK,
  type GoalsProgressResponse,
  localDate,
  type MetricsOverviewResponse,
} from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { MetricsService } from '../metrics/metrics.service';
import { validationError } from '../posts/posts.errors';
import { addMonths, currentMonth, lastDayOf, monthRange } from '../reports/report-month';

/** Meta gravada, na unidade da meta (taxa em percentual). */
export interface StoredGoal {
  metric: GoalMetric;
  target: number;
}

/**
 * Progresso das metas do mês (MTA-02.1, seção 3.5). Nada é gravado: o valor atual sai do
 * `MetricsService.overview` do mês local, sem filtros, a mesma conta dos KPIs (MTA-01.2). Roda no
 * contexto do tenant (requisição ou job); usado pela rota, pelo PDF mensal e pelos alertas.
 */
@Injectable()
export class GoalsProgressService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly metrics: MetricsService,
  ) {}

  /** Mês `AAAA-MM` (padrão: o corrente no fuso); fora da janela de 12 meses → 400 `VALIDATION_ERROR`. */
  async progress(
    locationId: string,
    month: string | undefined,
    now = new Date(),
  ): Promise<GoalsProgressResponse> {
    const { timezone } = await this.prisma.db.location.findFirstOrThrow({
      where: { id: locationId },
      select: { timezone: true },
    });
    const current = currentMonth(now, timezone);
    const target = month ?? current;
    if (target > current || target < addMonths(current, -GOALS_MAX_MONTHS_BACK)) {
      throw validationError('Escolha o mês corrente ou um dos 12 anteriores', [
        { path: 'month', message: 'Mês fora do período das metas' },
      ]);
    }
    const goals = await this.goalsOf(locationId);
    const overview = await this.metrics.overview(locationId, monthRange(target, now, timezone));
    return progressOf(target, now, timezone, goals, overview);
  }

  /** Metas gravadas, na ordem de `GOAL_METRICS`. */
  async goalsOf(locationId: string): Promise<StoredGoal[]> {
    const rows = await this.prisma.db.locationGoal.findMany({
      where: { locationId },
      select: { metric: true, target: true },
    });
    const byMetric = new Map(rows.map((row) => [row.metric, row.target.toNumber()]));
    return GOAL_METRICS.filter((metric) => byMetric.has(metric)).map((metric) => ({
      metric,
      target: byMetric.get(metric)!,
    }));
  }
}

/**
 * Aplica `goalProgress` às metas com os KPIs do overview do mês (`monthRange`). O mês fecha quando o
 * último dia dele já passou no fuso; aí o dia decorrido é o último.
 */
export function progressOf(
  month: string,
  now: Date,
  timezone: string,
  goals: readonly StoredGoal[],
  overview: MetricsOverviewResponse,
): GoalsProgressResponse {
  const today = localDate(now, timezone);
  const closed = lastDayOf(month) < today;
  const [year, m] = month.split('-').map(Number) as [number, number];
  const days = daysInMonth(year, m);
  const dayOfMonth = closed ? days : Number(today.slice(8, 10));
  return {
    month,
    closed,
    dayOfMonth,
    daysInMonth: days,
    goals: goals.map((goal) => {
      const current = goalCurrentFromKpis(goal.metric, overview.kpis);
      const { expected, status } = goalProgress({
        metric: goal.metric,
        target: goal.target,
        current,
        dayOfMonth,
        daysInMonth: days,
        closed,
      });
      return { metric: goal.metric, target: goal.target, current, expected, status };
    }),
    freshness: overview.freshness,
  };
}
