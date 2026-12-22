/** Contratos de métricas e dashboard (spec 04, modo entrega): dicionário, fórmulas e textos pt-BR. */

/** Redes com coleta de métricas (decisão 2 da spec 04; TikTok e YouTube na spec 10, MTY-03.1). */
export const METRIC_PLATFORMS = ['INSTAGRAM', 'FACEBOOK', 'TIKTOK', 'YOUTUBE'] as const;
export type MetricPlatform = (typeof METRIC_PLATFORMS)[number];

/** Escada de coleta do post (MET-01.1), contada de `published_at`. */
export const METRIC_LADDER_STAGES = ['T1H', 'T24H', 'T7D'] as const;
export type MetricLadderStage = (typeof METRIC_LADDER_STAGES)[number];

/**
 * Todos os marcos gravados em `post_metrics.stage` e nos snapshots: a escada e `IMPORT`, a coleta
 * única do post importado da rede (HIS-03.1), que fica fora da escada.
 */
export const METRIC_STAGES = [...METRIC_LADDER_STAGES, 'IMPORT'] as const;
export type MetricStage = (typeof METRIC_STAGES)[number];

const HOUR_MS = 3_600_000;
export const METRIC_STAGE_OFFSETS: Readonly<Record<MetricLadderStage, number>> = Object.freeze({
  T1H: HOUR_MS,
  T24H: 24 * HOUR_MS,
  T7D: 7 * 24 * HOUR_MS,
});
export const METRIC_STAGE_LABELS: Readonly<Record<MetricStage, string>> = Object.freeze({
  T1H: '1h',
  T24H: '24h',
  T7D: '7d',
  IMPORT: 'Na importação',
});

/** Dica do marco `IMPORT` na tabela de posts (HIS-03.3). */
export const METRIC_STAGE_IMPORT_HINT =
  'Valor acumulado até o dia da importação; posts antigos não são atualizados.';

/** Destino encerrado sem nenhuma coleta (post sumido ou TikTok privado, MTY-01.4). */
export const METRIC_STAGE_GONE_LABEL = 'Sem métricas na rede';

/**
 * Rótulo do dia das séries diárias da conta: Meta e YouTube Analytics fecham o dia no horário
 * do Pacífico, não no fuso da sub-conta (seção 2 das specs 04 e 10).
 */
export const METRIC_NETWORK_DAY_LABEL = 'Dia da rede (horário do Pacífico)';

/** Coleta atrasada só acontece com `published_at` de até 8 dias (MET-01.3). */
export const METRIC_COLLECT_MAX_AGE_DAYS = 8;

/** Maior marco da escada já alcançado com esta idade (índice em `METRIC_LADDER_STAGES`), ou -1. */
function ladderIndexAt(age: number): number {
  for (let i = METRIC_LADDER_STAGES.length - 1; i >= 0; i--) {
    if (age >= METRIC_STAGE_OFFSETS[METRIC_LADDER_STAGES[i]!]) return i;
  }
  return -1;
}

/**
 * Marco devido (MET-01.1, MET-01.3): o maior marco já alcançado e ainda não coletado,
 * ou `null`. Atraso coleta só o mais recente; nada depois de 8 dias.
 *
 * `IMPORT` (HIS-03.2): a coleta da importação vale pelos marcos que o post já tinha alcançado em
 * `collectedAt`; a escada segue dali (post com menos de 7 dias). Sem `collectedAt`, conta como
 * nenhum marco coletado.
 */
export function dueMetricStage(
  publishedAt: Date,
  now: Date,
  collected: MetricStage | null,
  collectedAt: Date | null = null,
): MetricLadderStage | null {
  const age = now.getTime() - publishedAt.getTime();
  if (age > METRIC_COLLECT_MAX_AGE_DAYS * 24 * HOUR_MS) return null;
  let done: number;
  if (collected === null) done = -1;
  else if (collected === 'IMPORT')
    done = collectedAt === null ? -1 : ladderIndexAt(collectedAt.getTime() - publishedAt.getTime());
  else done = METRIC_LADDER_STAGES.indexOf(collected);
  const reached = ladderIndexAt(age);
  return reached > done ? METRIC_LADDER_STAGES[reached]! : null;
}

/** Escada de espera entre tentativas (MET-01.4): 15 min, 30 min, 1 h, 2 h; 5ª falha encerra o marco. */
export const METRIC_RETRY_DELAYS_MIN = Object.freeze([15, 30, 60, 120] as const);
export const METRIC_MAX_FAILURES = 5;

/** Espera, em minutos, depois de `failures` falhas (1 a 4); `null` quando esgotou (≥ 5). */
export function metricRetryDelayMin(failures: number): number | null {
  if (failures >= METRIC_MAX_FAILURES) return null;
  return METRIC_RETRY_DELAYS_MIN[Math.max(failures, 1) - 1] ?? null;
}

/** Erros registrados na sincronização (enum `metric_sync_error`). */
export const METRIC_SYNC_ERRORS = ['PERMISSION_MISSING', 'AUTH', 'TEMPORARY', 'RATE_LIMITED'] as const;
export type MetricSyncError = (typeof METRIC_SYNC_ERRORS)[number];

/** Alertas de frescor por conta (MET-03.2). */
export const METRIC_ALERTS = [
  'STALE',
  'NEEDS_REAUTH',
  'DISCONNECTED',
  'PERMISSION_MISSING',
  'RATE_LIMITED',
  'TEMPORARY',
] as const;
export type MetricAlert = (typeof METRIC_ALERTS)[number];

/** Sem sincronização bem-sucedida há mais disto, a conta fica `STALE` (MET-03.2). */
export const METRIC_STALE_HOURS = 26;

export const METRIC_SYNC_MESSAGES: Readonly<Record<MetricAlert, string>> = Object.freeze({
  STALE: 'Sem atualização há mais de 26 h',
  NEEDS_REAUTH: 'Reconecte a conta para voltar a coletar',
  DISCONNECTED: 'Reconecte a conta para voltar a coletar',
  PERMISSION_MISSING: 'A conta não deu permissão de estatísticas. Reconecte e aceite todas as permissões',
  RATE_LIMITED: 'A rede está limitando as consultas; nova tentativa em breve',
  TEMPORARY: 'A rede está limitando as consultas; nova tentativa em breve',
});

/** Alertas cuja ação é reconectar (link para Contas, MET-03.2). */
export const METRIC_ALERTS_RECONNECT: readonly MetricAlert[] = Object.freeze([
  'NEEDS_REAUTH',
  'DISCONNECTED',
  'PERMISSION_MISSING',
]);

/** Métricas canônicas por post (dicionário da seção 2). Nulo = a rede não oferece. */
export const CANONICAL_METRICS = ['views', 'reach', 'likes', 'comments', 'shares', 'saves'] as const;
export type CanonicalMetric = (typeof CANONICAL_METRICS)[number];
export type CanonicalMetricValues = Record<CanonicalMetric, number | null>;

/** KPIs do dashboard (MET-04.2). */
export const KPIS = [
  'posts',
  'reach',
  'views',
  'likes',
  'comments',
  'shares',
  'saves',
  'engagement',
  'engagementRate',
  'followers',
  'followerGrowth',
] as const;
export type Kpi = (typeof KPIS)[number];

export const KPI_LABELS: Readonly<Record<Kpi, string>> = Object.freeze({
  posts: 'Publicações',
  reach: 'Alcance',
  views: 'Visualizações',
  likes: 'Curtidas e reações',
  comments: 'Comentários',
  shares: 'Compartilhamentos',
  saves: 'Salvamentos',
  engagement: 'Engajamento',
  engagementRate: 'Taxa de engajamento',
  followers: 'Seguidores',
  followerGrowth: 'Crescimento de seguidores',
});

export const KPI_TOOLTIPS: Readonly<Record<Kpi, string>> = Object.freeze({
  posts: 'Destinos publicados no período',
  reach: 'Soma do alcance dos posts publicados no período (último valor coletado)',
  views: 'Soma das visualizações dos posts publicados no período',
  likes: 'Curtidas no Instagram; todas as reações no Facebook',
  comments: 'Soma dos comentários dos posts publicados no período',
  shares: 'Soma dos compartilhamentos dos posts publicados no período',
  saves: 'Soma dos salvamentos (só Instagram)',
  engagement: 'Curtidas + comentários + compartilhamentos + salvamentos',
  engagementRate: 'Engajamento ÷ alcance (ou ÷ visualizações, nas redes que não informam alcance)',
  followers: 'Soma dos seguidores das contas no fim do período',
  followerGrowth: 'Seguidores no fim − seguidores no início, só contas com as duas fotos',
});

/** Ordenação da tabela de posts (MET-06.2): lista fechada. */
export const METRICS_SORTS = [
  'publishedAt',
  'reach',
  'views',
  'likes',
  'comments',
  'shares',
  'saves',
  'engagement',
  'engagementRate',
] as const;
export type MetricsSort = (typeof METRICS_SORTS)[number];

/** Presets de período, em dias (MET-04.1), e o máximo do personalizado. */
export const METRICS_PRESET_DAYS = Object.freeze([7, 14, 30, 90] as const);
export const METRICS_MAX_RANGE_DAYS = 93;

/** Erros de domínio das rotas de métricas (seção 4.3): nenhum código novo. */
export const METRICS_ERROR_CODES = Object.freeze([
  'LOCATION_NOT_FOUND',
  'SOCIAL_ACCOUNT_NOT_FOUND',
  'VALIDATION_ERROR',
  'RATE_LIMITED',
] as const);
export type MetricsErrorCode = (typeof METRICS_ERROR_CODES)[number];

/** `engagement = likes + comments + shares + saves`; nulos contam 0; os quatro nulos → nulo. */
export function engagementOf(
  values: Pick<CanonicalMetricValues, 'likes' | 'comments' | 'shares' | 'saves'>,
): number | null {
  const parts = [values.likes, values.comments, values.shares, values.saves];
  if (parts.every((part) => part === null)) return null;
  return parts.reduce<number>((sum, part) => sum + (part ?? 0), 0);
}

/**
 * Base do engajamento (MTY-03.2): o alcance quando positivo; senão as visualizações quando
 * positivas (TikTok e YouTube não informam alcance); senão nulo.
 */
export function engagementBaseOf(reach: number | null, views: number | null): number | null {
  if (reach !== null && reach > 0) return reach;
  if (views !== null && views > 0) return views;
  return null;
}

/** `engagement ÷ base` (fração, não %); nulo sem base positiva ou sem engajamento. Base: `engagementBaseOf`. */
export function engagementRateOf(engagement: number | null, base: number | null): number | null {
  if (engagement === null || base === null || base <= 0) return null;
  return engagement / base;
}

/** Variação % contra o período anterior (MET-04.3); nulo ("—") quando a base é 0 ou nula. */
export function deltaPct(value: number | null, previous: number | null): number | null {
  if (value === null || previous === null || previous === 0) return null;
  return ((value - previous) / Math.abs(previous)) * 100;
}
