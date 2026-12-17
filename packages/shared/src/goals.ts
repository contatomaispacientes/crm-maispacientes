/** Metas do mês e alertas (spec 13, seção 3.3). */
import type { Kpi } from './metrics.js';

// ---------------------------------------------------------------------------------------------
// Metas (MTA-01)
// ---------------------------------------------------------------------------------------------

/** Indicadores das metas, na ordem de exibição (MTA-01.1). Mesmos valores do enum `goal_metric`. */
export const GOAL_METRICS = ['POSTS', 'REACH', 'ENGAGEMENT_RATE', 'FOLLOWER_GROWTH'] as const;
export type GoalMetric = (typeof GOAL_METRICS)[number];

export const GOAL_METRIC_LABELS: Readonly<Record<GoalMetric, string>> = Object.freeze({
  POSTS: 'Posts publicados',
  REACH: 'Alcance',
  ENGAGEMENT_RATE: 'Taxa de engajamento',
  FOLLOWER_GROWTH: 'Novos seguidores',
});

/**
 * Limites de cada meta (MTA-01.1): mínimo, máximo e casas decimais. A Taxa de engajamento é
 * percentual (`3` = 3%).
 */
export const GOAL_LIMITS: Readonly<Record<GoalMetric, { min: number; max: number; decimals: number }>> =
  Object.freeze({
    POSTS: { min: 1, max: 1_000, decimals: 0 },
    REACH: { min: 1, max: 100_000_000, decimals: 0 },
    ENGAGEMENT_RATE: { min: 0.1, max: 100, decimals: 2 },
    FOLLOWER_GROWTH: { min: 1, max: 1_000_000, decimals: 0 },
  });

/** KPI do overview que mede cada meta (MTA-01.2). */
export const GOAL_METRIC_KPI: Readonly<Record<GoalMetric, Kpi>> = Object.freeze({
  POSTS: 'posts',
  REACH: 'reach',
  ENGAGEMENT_RATE: 'engagementRate',
  FOLLOWER_GROWTH: 'followerGrowth',
});

/** Fração do KPI (`0.0312`) → percentual da meta (`3.12`), com 4 casas para não carregar ruído de ponto flutuante. */
export const ratePct = (fraction: number): number => Math.round(fraction * 1_000_000) / 10_000;

/**
 * Valor atual de uma meta a partir dos KPIs do overview do mês (MTA-01.2), na unidade da meta: a
 * taxa vira percentual. Nulo = sem dados.
 */
export function goalCurrentFromKpis(
  metric: GoalMetric,
  kpis: Readonly<Record<Kpi, { value: number | null }>>,
): number | null {
  const value = kpis[GOAL_METRIC_KPI[metric]].value;
  if (value === null) return null;
  return metric === 'ENGAGEMENT_RATE' ? ratePct(value) : value;
}

/** Meses anteriores ao corrente que o progresso aceita (MTA-02.2); a conferência é da api, no fuso. */
export const GOALS_MAX_MONTHS_BACK = 12;

// ---------------------------------------------------------------------------------------------
// Progresso (MTA-02.1)
// ---------------------------------------------------------------------------------------------

export const GOAL_STATUSES = ['ACHIEVED', 'ON_TRACK', 'BEHIND', 'NO_DATA'] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

export const GOAL_STATUS_LABELS: Readonly<Record<GoalStatus, string>> = Object.freeze({
  ACHIEVED: 'Atingida',
  ON_TRACK: 'No ritmo',
  BEHIND: 'Abaixo do ritmo',
  NO_DATA: 'Sem dados',
});

/** Rótulo do PDF mensal (MTA-02.3): só o resultado do mês fechado. */
export const GOAL_RESULT_LABELS = Object.freeze({ achieved: 'Atingida', missed: 'Não atingida' });

export interface GoalProgressInput {
  metric: GoalMetric;
  /** Na unidade da meta (taxa em percentual). */
  target: number;
  /** Valor atual na unidade da meta; nulo = sem dados. */
  current: number | null;
  /** Dia local de hoje (1 a `daysInMonth`); ignorado no mês fechado. */
  dayOfMonth: number;
  daysInMonth: number;
  /** Mês já terminado: o esperado é a meta inteira. */
  closed: boolean;
}

export interface GoalProgress {
  /** Valor esperado para hoje (ritmo linear), com até 4 casas. */
  expected: number;
  status: GoalStatus;
  /** `current ÷ target` (pode passar de 1); nulo sem dados. */
  ratio: number | null;
}

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

/**
 * Progresso de uma meta (MTA-02.1). Esperado = meta × dias decorridos (contando hoje) ÷ dias do mês;
 * no mês fechado e na Taxa de engajamento (que não acumula), a própria meta.
 */
export function goalProgress(input: GoalProgressInput): GoalProgress {
  const { metric, target, closed } = input;
  const days = Math.max(1, input.daysInMonth);
  const elapsed = Math.min(days, Math.max(1, input.dayOfMonth));
  const expected = closed || metric === 'ENGAGEMENT_RATE' ? target : round4((target * elapsed) / days);
  if (input.current === null) return { expected, status: 'NO_DATA', ratio: null };
  // O atual nas casas da meta, como a tela e o PDF mostram (`goalValueLabel`): 2,9996% é "3%" e
  // atinge a meta de 3%, em vez de aparecer "3% de 3%" abaixo do ritmo.
  const scale = 10 ** GOAL_LIMITS[metric].decimals;
  const current = Math.round(input.current * scale) / scale;
  const status: GoalStatus = current >= target ? 'ACHIEVED' : current >= expected ? 'ON_TRACK' : 'BEHIND';
  return { expected, status, ratio: target > 0 ? current / target : null };
}

/** Dias do mês (`month` de 1 a 12). */
export const daysInMonth = (year: number, month: number): number =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

// ---------------------------------------------------------------------------------------------
// Alertas (MTA-03)
// ---------------------------------------------------------------------------------------------

/** Ajustes dos alertas de uma sub-conta (MTA-03.5); colunas de `location_alert_settings`. */
export interface AlertSettings {
  noPostsEnabled: boolean;
  /** N dias (MTA-03.1). */
  noPostsDays: number;
  engagementDropEnabled: boolean;
  /** X % de queda relativa (MTA-03.2). */
  engagementDropPct: number;
  goalsBehindEnabled: boolean;
}

/** Ajustes sem linha gravada (MTA-03.5): os três ligados, com os padrões. */
export const ALERT_DEFAULTS: Readonly<AlertSettings> = Object.freeze({
  noPostsEnabled: true,
  noPostsDays: 5,
  engagementDropEnabled: true,
  engagementDropPct: 30,
  goalsBehindEnabled: true,
});

/** Faixas de N (dias, MTA-03.1) e X (%, MTA-03.2), as mesmas dos CHECKs do banco. */
export const ALERT_LIMITS = Object.freeze({
  noPostsDays: { min: 1, max: 14 },
  engagementDropPct: { min: 10, max: 90 },
});

/** Hora local a partir da qual a varredura confere os alertas do dia (MTA-03.1 a 03.3). */
export const ALERTS_LOCAL_HOUR = 9;
/**
 * Dia local do alerta de queda de engajamento (MTA-03.2): o dia 8, para que os posts do fim do mês
 * que fechou já estejam em T+7d (métricas maduras). Compara o mês anterior ao atual com o antes dele.
 */
export const ENGAGEMENT_DROP_DAY = 8;
/** Dia local do alerta de metas abaixo do ritmo (MTA-03.3). */
export const GOALS_BEHIND_DAY = 20;
/** Mínimo de posts publicados em cada um dos dois meses para comparar a taxa (MTA-03.2). */
export const ENGAGEMENT_DROP_MIN_POSTS = 5;

/**
 * Queda relativa da taxa de engajamento em % (MTA-03.2): `(anterior − atual) ÷ anterior × 100`.
 * Negativa quando subiu; nula sem as duas taxas ou com a anterior zero.
 */
export function engagementDropOf(prevRate: number | null, rate: number | null): number | null {
  if (prevRate === null || rate === null || prevRate <= 0) return null;
  return ((prevRate - rate) / prevRate) * 100;
}

/**
 * Semana ISO de um dia local `AAAA-MM-DD` (segunda a domingo), como `AAAA-Www`: o período do dedupe
 * do alerta "Sem posts agendados" (MTA-03.1, ADR-029).
 */
export function isoWeekKey(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const day = new Date(Date.UTC(y, m - 1, d));
  const weekday = day.getUTCDay() || 7;
  // A quinta-feira da semana decide o ano ISO.
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const year = day.getUTCFullYear();
  const week = Math.ceil(((day.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}
