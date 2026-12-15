import {
  KPIS,
  type Kpi,
  METRIC_ALERTS,
  METRIC_PLATFORMS,
  METRIC_STAGES,
  METRIC_SYNC_ERRORS,
  type MetricAlert,
  type MetricPlatform,
  type MetricStage,
  METRICS_MAX_RANGE_DAYS,
  METRICS_SORTS,
} from '../metrics.js';
import type { PostFormat } from '../posts.js';
import { z } from '../zod.js';
import { paginationShape, UuidSchema } from './common.js';
import type { PostThumbnail } from './posts.js';

export const MetricPlatformEnum = z.enum(METRIC_PLATFORMS);
export const MetricStageEnum = z.enum(METRIC_STAGES);
export const MetricSyncErrorEnum = z.enum(METRIC_SYNC_ERRORS);
export const MetricAlertEnum = z.enum(METRIC_ALERTS);
export const KpiEnum = z.enum(KPIS);
export const MetricsSortEnum = z.enum(METRICS_SORTS);

const DAY_MS = 86_400_000;
const hasNoRepeats = (values: readonly string[]) => new Set(values).size === values.length;
const NO_REPEATS_ERROR = { error: 'Há itens repetidos' };
/** Na query string, listas chegam como texto único, separado por vírgula ou repetido. */
const splitCsv = (value: unknown) => (typeof value === 'string' ? value.split(',') : value);

const filterShape = {
  /** Dias no fuso da sub-conta, inclusivos (MET-04.1). */
  from: z.iso.date(),
  to: z.iso.date(),
  accountIds: z
    .preprocess(splitCsv, z.array(UuidSchema).min(1).max(25).refine(hasNoRepeats, NO_REPEATS_ERROR))
    .optional(),
  platforms: z
    .preprocess(
      splitCsv,
      z.array(MetricPlatformEnum).min(1).max(METRIC_PLATFORMS.length).refine(hasNoRepeats, NO_REPEATS_ERROR),
    )
    .optional(),
};

/** Período invertido ou maior que 93 dias inclusivos → 400 `VALIDATION_ERROR` (seção 4.3). */
export function withMetricsRangeRules<T extends z.ZodType<{ from: string; to: string }>>(schema: T) {
  return schema
    .refine((q) => q.from <= q.to, {
      error: 'A data inicial precisa ser anterior ou igual à final',
      path: ['to'],
    })
    .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / DAY_MS < METRICS_MAX_RANGE_DAYS, {
      error: `O intervalo pode ter no máximo ${METRICS_MAX_RANGE_DAYS} dias`,
      path: ['to'],
    });
}

/** Filtro comum de `overview` e `daily` (MET-04.1). */
export const MetricsFilter = withMetricsRangeRules(z.strictObject(filterShape));
export type MetricsFilterInput = z.infer<typeof MetricsFilter>;

/** Filtros e ordenação da tabela de posts, sem paginação (também a base do CSV da spec 07). */
export const metricsPostsTableShape = {
  ...filterShape,
  sort: MetricsSortEnum.default('publishedAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
};

/** Tabela de posts (MET-06.2); o ranking é `sort=engagement&order=desc&pageSize=5` (MET-06.3). */
export const MetricsPostsQuery = withMetricsRangeRules(
  z.strictObject({ ...metricsPostsTableShape, ...paginationShape }),
);
export type MetricsPostsQueryInput = z.infer<typeof MetricsPostsQuery>;

// ---------------------------------------------------------------------------------------------
// Respostas (seção 4.6). Valores nulos = sem dado ("—" no front), nunca zero.
// ---------------------------------------------------------------------------------------------

export interface MetricsRange {
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
}

export interface KpiValue {
  value: number | null;
  previous: number | null;
  /** `deltaPct(value, previous)`; nulo quando a base é 0 ou nula (MET-04.3). */
  deltaPct: number | null;
}

export interface MetricsFreshnessAccount {
  accountId: string;
  name: string;
  platform: MetricPlatform;
  lastSuccessAt: string | null;
  alert: MetricAlert | null;
}

export interface MetricsOverviewResponse {
  range: MetricsRange;
  kpis: Record<Kpi, KpiValue>;
  freshness: {
    /** Sincronização bem-sucedida mais antiga entre as contas filtradas (MET-03.1). */
    oldestSuccessAt: string | null;
    accounts: MetricsFreshnessAccount[];
  };
}

export interface MetricsDay {
  date: string;
  posts: number;
  engagement: number;
  followers: number | null;
  /** Dia da Meta (horário do Pacífico), não somável entre dias. */
  accountReach: number | null;
  accountViews: number | null;
}

export interface MetricsDailyResponse {
  days: MetricsDay[];
}

export interface MetricTotals {
  posts: number;
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  engagement: number | null;
  /** Σ engajamento ÷ Σ base dos posts com base > 0 (fração; base = alcance ou visualizações, MTY-03.2). */
  engagementRate: number | null;
}

export interface MetricsPostItem {
  targetId: string;
  postId: string;
  accountId: string;
  platform: MetricPlatform;
  format: PostFormat;
  publishedAt: string;
  /** Até 120 caracteres da legenda efetiva. */
  captionExcerpt: string;
  thumbnail: PostThumbnail | null;
  permalink: string | null;
  /** Marco do valor exibido; nulo = "Aguardando primeira coleta" (MET-03.3). */
  stage: MetricStage | null;
  /**
   * Coleta encerrada (`post_metrics.done`). Com `stage` nulo = "Sem métricas na rede" (post sumido
   * ou TikTok privado, MTY-01.4). Opcional até o servidor preencher (tarefa 4 da spec 10).
   */
  done?: boolean;
  collectedAt: string | null;
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  engagement: number | null;
  engagementRate: number | null;
}

export interface MetricsPostsResponse {
  items: MetricsPostItem[];
  total: number;
  totals: MetricTotals;
}
