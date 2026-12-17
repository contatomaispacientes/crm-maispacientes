/** Contratos das metas e dos alertas (spec 13, seções 3.3 e 3.4). */
import {
  ALERT_LIMITS,
  type AlertSettings,
  GOAL_LIMITS,
  GOAL_METRICS,
  GOAL_STATUSES,
  type GoalMetric,
  type GoalStatus,
} from '../goals.js';
import { z } from '../zod.js';
import type { MetricsOverviewResponse } from './metrics.js';
import { ReportMonth } from './reports.js';

export const GoalMetricEnum = z.enum(GOAL_METRICS);
export const GoalStatusEnum = z.enum(GOAL_STATUSES);

/** Tem no máximo `decimals` casas (tolerância para o ponto flutuante). */
const hasDecimals = (value: number, decimals: number) => {
  const scaled = value * 10 ** decimals;
  return Math.abs(scaled - Math.round(scaled)) < 1e-9;
};

/** Uma meta (MTA-01.1): o alvo respeita o mínimo, o máximo e as casas do indicador. */
export const GoalItem = z
  .strictObject({ metric: GoalMetricEnum, target: z.number() })
  .superRefine((goal, ctx) => {
    const limits = GOAL_LIMITS[goal.metric];
    if (goal.target < limits.min || goal.target > limits.max) {
      ctx.addIssue({
        code: 'custom',
        path: ['target'],
        message: `Use um valor de ${limits.min.toLocaleString('pt-BR')} a ${limits.max.toLocaleString('pt-BR')}`,
      });
    } else if (!hasDecimals(goal.target, limits.decimals)) {
      ctx.addIssue({
        code: 'custom',
        path: ['target'],
        message:
          limits.decimals === 0 ? 'Use um número inteiro' : `Use até ${limits.decimals} casas decimais`,
      });
    }
  });
export type GoalItemInput = z.infer<typeof GoalItem>;

/** Ajustes dos três alertas (MTA-03.5). */
export const AlertSettingsBody = z.strictObject({
  noPostsEnabled: z.boolean(),
  noPostsDays: z.number().int().min(ALERT_LIMITS.noPostsDays.min).max(ALERT_LIMITS.noPostsDays.max),
  engagementDropEnabled: z.boolean(),
  engagementDropPct: z
    .number()
    .int()
    .min(ALERT_LIMITS.engagementDropPct.min)
    .max(ALERT_LIMITS.engagementDropPct.max),
  goalsBehindEnabled: z.boolean(),
}) satisfies z.ZodType<AlertSettings>;

/** `PUT goals`: substitui as metas inteiras (0 a 4, sem repetir indicador) e grava os alertas. */
export const GoalsBody = z.strictObject({
  goals: z
    .array(GoalItem)
    .max(GOAL_METRICS.length)
    .refine((goals) => new Set(goals.map((goal) => goal.metric)).size === goals.length, {
      error: 'Há indicadores repetidos',
    }),
  alerts: AlertSettingsBody,
});
export type GoalsInput = z.infer<typeof GoalsBody>;

/** `GET`/`PUT goals`: metas na ordem de `GOAL_METRICS`; sem nada gravado, `[]`, alertas padrão e nulos. */
export interface GoalsResponse {
  goals: { metric: GoalMetric; target: number }[];
  alerts: AlertSettings;
  /** ISO 8601 da última mudança (metas ou alertas); nulo se nunca gravado. */
  updatedAt: string | null;
  /** Nome de quem mudou por último; nulo se nunca gravado. */
  updatedBy: string | null;
}

/**
 * `GET goals/progress?month=AAAA-MM` (MTA-02.2). Sem `month`, o mês atual; a janela (mês atual e
 * 12 anteriores, `GOALS_MAX_MONTHS_BACK`) é conferida pela api no fuso da sub-conta.
 */
export const GoalsProgressQuery = z.strictObject({ month: ReportMonth.optional() });
export type GoalsProgressQueryInput = z.infer<typeof GoalsProgressQuery>;

export interface GoalProgressItem {
  metric: GoalMetric;
  target: number;
  /** Nulo = sem dados (`NO_DATA`). Taxa em percentual. */
  current: number | null;
  expected: number;
  status: GoalStatus;
}

export interface GoalsProgressResponse {
  /** `AAAA-MM`. */
  month: string;
  /** Mês já terminado no fuso da sub-conta. */
  closed: boolean;
  /** Dia local de hoje; no mês fechado, `daysInMonth`. */
  dayOfMonth: number;
  daysInMonth: number;
  /** Na ordem de `GOAL_METRICS`; vazio sem metas. */
  goals: GoalProgressItem[];
  freshness: MetricsOverviewResponse['freshness'];
}
