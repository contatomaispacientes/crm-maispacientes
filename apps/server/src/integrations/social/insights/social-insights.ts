/**
 * Contrato dos adapters de métricas (spec 04, seção 4.4). Cada rede implementa um; a coleta
 * (`modules/metrics/collect.service.ts`, tarefa 4) grava o que voltar e decide a nova tentativa
 * pelos erros abaixo e pelos de `social-provider.ts` (`ProviderAuthError` → reconexão,
 * `ProviderTemporaryError` → espera crescente).
 */
import type { CollabInviteStatus, PostFormat } from '@crmsociais/shared';
import { z } from '@crmsociais/shared';
import type { MetaError } from '../meta-graph';
import type { PublishCredentials } from '../publishers/social-publisher';

export type { PublishCredentials };

/** Redes com adapter de métricas (spec 04; TikTok e YouTube pela spec 10). */
export type InsightsPlatform = 'INSTAGRAM' | 'FACEBOOK' | 'TIKTOK' | 'YOUTUBE';
export const INSIGHTS_PLATFORMS: readonly InsightsPlatform[] = ['INSTAGRAM', 'FACEBOOK', 'TIKTOK', 'YOUTUBE'];

/**
 * As seis métricas canônicas (seção 2). Valor que a rede não oferece fica `null`, nunca zero.
 * TODO(tarefa 1): trocar pelo tipo do `packages/shared` (`schemas/metrics.ts`) quando ele existir.
 */
export type MetricValues = {
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
};

export const EMPTY_METRICS: MetricValues = {
  views: null,
  reach: null,
  likes: null,
  comments: null,
  shares: null,
  saves: null,
};

export interface AccountDay {
  /** `YYYY-MM-DD`, dia da Meta (horário do Pacífico), não o fuso da sub-conta. */
  date: string;
  reach: number | null;
  views: number | null;
}

export interface AccountMetrics {
  /** Foto no momento da coleta. */
  followers: number | null;
  /** Um item por dia da Meta pedido; vazio se a rede recusou as métricas diárias da conta. */
  days: AccountDay[];
  /**
   * A rede deu os seguidores, mas negou só a permissão das métricas diárias (YouTube sem a
   * Analytics): a coleta grava os seguidores e registra `PERMISSION_MISSING` (MTY-01.3).
   */
  permissionMissing?: boolean;
}

/** O que a coleta sabe do destino além do id externo (spec 10, MTY-01.4). Nunca token. */
export interface PostMetricsTarget {
  /** Publicado como privado (TikTok `SELF_ONLY`): a rede não tem métricas dele. */
  privateVideo: boolean;
}

/**
 * Métricas do post e, quando o adapter descobriu o id definitivo do post na rede (TikTok: o
 * `publish_id` guardado enquanto o vídeo estava em moderação), o id e o link para gravar no destino.
 */
export type PostMetricsResult = MetricValues & {
  resolved?: { externalId: string; permalink: string | null };
};

export interface SocialInsights {
  readonly platform: InsightsPlatform;
  /**
   * Quantos dias completos da rede a coleta diária pede (`lastCompleteMetaDays(now, n)`, spec 10,
   * seção 4.2): Meta 2, YouTube 5 (a Analytics chega com até ~72 h de atraso), TikTok 0 (só seguidores).
   */
  readonly dailyWindowDays: number;
  /** Métricas acumuladas do post (`externalPostId` = `post_targets.external_id`). */
  postMetrics(
    credentials: PublishCredentials,
    externalPostId: string,
    format: PostFormat,
    target?: PostMetricsTarget,
  ): Promise<PostMetricsResult>;
  /**
   * Seguidores agora e alcance e visualizações de cada dia da Meta em `[since, until)`. Passe
   * fronteiras de dia da Meta (`lastCompleteMetaDays`).
   */
  accountMetrics(credentials: PublishCredentials, since: Date, until: Date): Promise<AccountMetrics>;
  /**
   * Posts da conta na rede publicados a partir de `since`, do mais novo ao mais velho (spec 15,
   * seção 2). Devolve no máximo `limit`; `nextCursor` continua de onde parou e é `null` no fim da
   * lista ou ao passar de `since`.
   */
  listNativePosts(credentials: PublishCredentials, options: ListNativePostsOptions): Promise<NativePostPage>;
  /**
   * Histórico diário da conta em `[since, until)`, no dia da rede (spec 15, HIS-03.4/03.5). Só os
   * dias que a rede devolveu; seguidores só onde a rede permite reconstruir (YouTube).
   */
  accountHistory(
    credentials: PublishCredentials,
    range: { since: Date; until: Date },
  ): Promise<AccountHistoryDay[]>;
  /**
   * Status dos convites de colaboração da mídia (spec 16, COL-03.1). Só no Instagram; `mediaId` é o
   * `post_targets.external_id` guardado, nunca um valor do cliente (COL-06.1).
   */
  collabInvites?(credentials: PublishCredentials, mediaId: string): Promise<CollabInviteRead[]>;
}

/** Um convite lido na rede: o @ em minúsculas e o status (COL-03.1). */
export interface CollabInviteRead {
  username: string;
  status: CollabInviteStatus;
}

/** `invite_status` da Meta → status, sem diferenciar maiúsculas; o resto vira `UNKNOWN`. */
export const collabInviteStatusOf = (value: string | undefined): CollabInviteStatus => {
  switch (value?.trim().toLowerCase()) {
    case 'accepted':
      return 'ACCEPTED';
    case 'pending':
      return 'PENDING';
    case 'declined':
      return 'DECLINED';
    default:
      return 'UNKNOWN';
  }
};

// ── Histórico (spec 15) ─────────────────────────────────────────────────────────────────────

export interface ListNativePostsOptions {
  since: Date;
  cursor: string | null;
  limit: number;
}

export interface NativePost {
  externalId: string;
  /**
   * Outros ids do mesmo post na rede, que um destino publicado pelo sistema pode ter guardado (spec
   * 15, HIS-02.2): no Facebook, o id do vídeo (`POST /{page}/videos` devolve só ele), enquanto a
   * lista traz o id do post da Página. A deduplicação confere todos.
   */
  aliasIds?: string[];
  publishedAt: Date;
  caption: string;
  format: PostFormat;
  permalink: string | null;
  /** URL `https` da capa na rede, só para o servidor baixar (ADR-006). Nunca vai a log. */
  coverUrl: string | null;
  /** Quando a própria lista já traz as contagens (Instagram parcial, TikTok, YouTube). */
  metrics: MetricValues | null;
}

export interface NativePostPage {
  posts: NativePost[];
  nextCursor: string | null;
}

export interface AccountHistoryDay {
  /** `YYYY-MM-DD` no dia da rede (Meta e Google: Pacífico), como em `AccountDay`. */
  date: string;
  reach: number | null;
  views: number | null;
  followers: number | null;
}

/** Tamanho da próxima página: o que falta para `limit`, sem passar do máximo da rede. */
export const pageSize = (limit: number, collected: number, max: number) =>
  Math.max(1, Math.min(max, limit - collected));

/** Só URLs `https` (capa e link): o resto vira `null`. */
export const httpsUrl = (value: string | null | undefined): string | null => {
  if (!value) return null;
  try {
    return new URL(value).protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
};

/** Janelas de até `days` dias da rede dentro de `[since, until)`, em fronteiras de dia da Meta. */
export const metaRangeWindows = (since: Date, until: Date, days: number) => {
  const windows: { since: Date; until: Date }[] = [];
  let start = since;
  while (start < until) {
    const next = metaDayStart(addDays(metaDate(start), days));
    const end = next < until ? next : until;
    windows.push({ since: start, until: end });
    start = end;
  }
  return windows;
};

/**
 * A conta não deu a permissão de métricas (`#10`/`#200` nesta chamada). Ao contrário da regra geral
 * da spec 01, **não** vira `NEEDS_REAUTH`: a publicação segue e a coleta registra
 * `PERMISSION_MISSING` (MET-01.6, decisão 4 da spec 04).
 */
export class InsightsPermissionError extends Error {
  constructor() {
    super('A conta não deu permissão de métricas');
    this.name = 'InsightsPermissionError';
  }
}

/** O post não existe mais na rede (`#100` com subcódigo 33 no id do post): para de coletar (MET-01.7). */
export class InsightsTargetGoneError extends Error {
  constructor() {
    super('O post não existe mais na rede');
    this.name = 'InsightsTargetGoneError';
  }
}

/** Não há adapter de métricas para a rede neste ambiente. */
export class InsightsNotConfiguredError extends Error {
  constructor(public readonly platform: string) {
    super(`Métricas não configuradas para ${platform}`);
    this.name = 'InsightsNotConfiguredError';
  }
}

/** Uso interno dos adapters: a rede recusou o nome de uma métrica (`#100` sem subcódigo 33). */
export class InsightsMetricRejectedError extends Error {
  constructor() {
    super('Métrica recusada pela rede');
    this.name = 'InsightsMetricRejectedError';
  }
}

/** Subcódigo da Meta para mídia publicada antes da conversão em conta profissional (⚠ sandbox). */
export const MEDIA_BEFORE_BUSINESS_SUBCODE = 2108006;

/**
 * Uso interno do adapter do Instagram: a mídia é anterior à conta profissional e não tem insights
 * (spec 15, seção 2). Ficam só as contagens dos campos da mídia.
 */
export class InsightsMediaBeforeBusinessError extends Error {
  constructor() {
    super('Mídia anterior à conta profissional');
    this.name = 'InsightsMediaBeforeBusinessError';
  }
}

/**
 * Mapa de erro das chamadas de métricas, consultado antes da regra geral de `meta-graph.ts`
 * (`#190` → `ProviderAuthError`; limite e 5xx → `ProviderTemporaryError`).
 * - `post`: chamada no id do post; `100/33` = post sumido.
 * - `account`: chamada no id da conta; `100/33` segue a regra geral (conta indisponível).
 * - `fallback`: a segunda chamada não cai de novo no fallback (`#100` vira temporário).
 */
export const insightsErrorMap =
  (scope: 'post' | 'account', options: { fallback?: boolean } = {}) =>
  (error: MetaError): Error | undefined => {
    if (error.code === 10 || error.code === 200) return new InsightsPermissionError();
    if (error.code === 100 && error.error_subcode === 33) {
      return scope === 'post' ? new InsightsTargetGoneError() : undefined;
    }
    if (scope === 'post' && error.code === 100 && error.error_subcode === MEDIA_BEFORE_BUSINESS_SUBCODE) {
      return new InsightsMediaBeforeBusinessError();
    }
    if (error.code === 100 && !options.fallback) return new InsightsMetricRejectedError();
    return undefined;
  };

/**
 * Mapa de erro das listas do histórico (spec 15): permissão negada encerra a importação como
 * `PARTIAL` (não vira reconexão); o resto segue a regra geral de `meta-graph.ts`.
 */
export const listErrorMap = (error: MetaError): Error | undefined =>
  error.code === 10 || error.code === 200 ? new InsightsPermissionError() : undefined;

const insightItemSchema = z.object({
  name: z.string(),
  values: z.array(z.object({ value: z.unknown(), end_time: z.string().optional() })).optional(),
  total_value: z.object({ value: z.unknown() }).optional(),
});

export const insightsSchema = z.object({ data: z.array(insightItemSchema) });
export type InsightItem = z.output<typeof insightItemSchema>;

/** Contagem válida ou `null` (a Meta às vezes manda objeto, em métricas com quebra). */
export const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;

/** Valor acumulado (`lifetime`) ou total de uma métrica, pelo nome. */
export const lifetimeValue = (items: readonly InsightItem[], name: string): number | null => {
  const item = items.find((i) => i.name === name);
  if (!item) return null;
  return count(item.total_value?.value ?? item.values?.[0]?.value);
};

// ── Dia da Meta ───────────────────────────────────────────────────────────────────────────────
// As métricas diárias da Meta fecham o dia no horário do Pacífico (seção 2, decisão a aprovar).

export const META_TIME_ZONE = 'America/Los_Angeles';

const dateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: META_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const hourFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: META_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** `YYYY-MM-DD` do instante no dia da Meta. */
export const metaDate = (instant: Date) => dateFormat.format(instant);

/** Soma dias a uma data `YYYY-MM-DD`. */
export const addDays = (date: string, days: number) => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

/** Instante em que começa o dia da Meta `date` (00:00 no Pacífico: UTC−8 ou UTC−7). */
export const metaDayStart = (date: string): Date => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  for (const offsetHours of [8, 7]) {
    const candidate = new Date(Date.UTC(y, m - 1, d, offsetHours));
    if (metaDate(candidate) === date && hourFormat.format(candidate) === '00:00') return candidate;
  }
  throw new Error(`Data inválida: ${date}`);
};

/** Os `count` últimos dias completos da Meta antes de `now` (MET-02.1 usa 2). */
export const lastCompleteMetaDays = (now: Date, days: number) => {
  const today = metaDate(now);
  return { since: metaDayStart(addDays(today, -days)), until: metaDayStart(today) };
};

/** Janelas de um dia da Meta dentro de `[since, until)`. */
export const metaDayWindows = (since: Date, until: Date) => {
  const windows: { date: string; since: Date; until: Date }[] = [];
  let start = since;
  while (start < until) {
    const date = metaDate(start);
    const next = metaDayStart(addDays(date, 1));
    windows.push({ date, since: start, until: next < until ? next : until });
    start = next;
  }
  return windows;
};

export const unixSeconds = (instant: Date) => String(Math.floor(instant.getTime() / 1000));
