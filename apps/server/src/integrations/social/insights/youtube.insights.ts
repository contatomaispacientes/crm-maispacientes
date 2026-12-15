/**
 * Métricas do YouTube (spec 10, seção 2), com o token do Google já renovado pela conexão.
 * - Post: Data API `videos?part=statistics` (1 unidade de cota); só visualizações, curtidas e
 *   comentários. Alcance, compartilhamentos e salvamentos ficam nulos (decisão 3).
 * - Conta: inscritos pela Data API (`channels?part=statistics`) e visualizações diárias pela
 *   YouTube Analytics (`reports`, `channel==MINE`), no dia do Pacífico, como a Meta.
 * O token vai só no cabeçalho `Authorization`; `socialRequest` nunca loga URL, cabeçalho nem corpo.
 */
import type { PostFormat } from '@crmsociais/shared';
import { z } from '@crmsociais/shared';
import { socialRequest, type SocialResponse } from '../http';
import { ProviderAuthError, ProviderTemporaryError } from '../social-provider';
import {
  type AccountDay,
  type AccountMetrics,
  addDays,
  count,
  InsightsPermissionError,
  InsightsTargetGoneError,
  metaDate,
  type PostMetricsResult,
  type PublishCredentials,
  type SocialInsights,
} from './social-insights';

const VIDEOS_URL = 'https://www.googleapis.com/youtube/v3/videos';
const CHANNELS_URL = 'https://www.googleapis.com/youtube/v3/channels';
const ANALYTICS_URL = 'https://youtubeanalytics.googleapis.com/v2/reports';

/** A Data API manda os contadores como texto (`"1234"`); ausente = a rede não informa. */
const counter = z.union([z.string(), z.number()]).optional();

const videosSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string(),
        statistics: z.object({ viewCount: counter, likeCount: counter, commentCount: counter }).optional(),
      }),
    )
    .default([]),
});

const channelsSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string(),
        statistics: z
          .object({ subscriberCount: counter, hiddenSubscriberCount: z.boolean().optional() })
          .optional(),
      }),
    )
    .default([]),
});

const reportSchema = z.object({
  columnHeaders: z.array(z.object({ name: z.string() })),
  rows: z.array(z.array(z.unknown())).optional(),
});

const apiErrorSchema = z.object({
  error: z.object({ errors: z.array(z.object({ reason: z.string().optional() })).optional() }),
});
const reasonsOf = (body: unknown) =>
  (apiErrorSchema.safeParse(body).data?.error.errors ?? []).map((item) => item.reason ?? '');

const RATE_LIMIT_REASONS = new Set([
  'quotaExceeded',
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'dailyLimitExceeded',
]);

/** Cota e limite chegam como 403 com motivo, não como 429: viram `RATE_LIMITED` (MET-01.4). */
const isRateLimit = ({ status, body }: SocialResponse) =>
  status === 403 && reasonsOf(body).some((reason) => RATE_LIMIT_REASONS.has(reason));

/** Sem a permissão de métricas: não é reconexão (MTY-01.3), ao contrário da publicação. */
const PERMISSION_REASONS = new Set(['insufficientPermissions', 'forbidden']);

/** Relatório ou métrica que a Analytics não oferece para o canal (400 da consulta). */
class ReportUnavailableError extends Error {}

/**
 * Erros da seção 2 da spec 10. 401 é temporário, como na publicação e na verificação da spec 01: pode
 * ser só o acesso vencido antes da hora, e a renovação seguinte decide a reconexão pelo `invalid_grant`.
 * 429, 5xx e cota já saíram de `socialRequest` como `ProviderTemporaryError`.
 */
function apiError(response: SocialResponse, scope: 'video' | 'channel' | 'report'): Error {
  const reasons = reasonsOf(response.body);
  if (response.status === 401) return new ProviderTemporaryError('BAD_RESPONSE');
  if (response.status === 403 && reasons.some((reason) => PERMISSION_REASONS.has(reason))) {
    return new InsightsPermissionError();
  }
  if (scope === 'video' && response.status === 404 && reasons.includes('videoNotFound')) {
    return new InsightsTargetGoneError();
  }
  if (scope === 'report' && response.status === 400) return new ReportUnavailableError();
  return new ProviderTemporaryError('BAD_RESPONSE');
}

const parse = <T extends z.ZodType>(schema: T, body: unknown): z.output<T> => {
  const result = schema.safeParse(body);
  if (!result.success) throw new ProviderTemporaryError('BAD_RESPONSE');
  return result.data;
};

/** Texto ou número da Data API → contagem; ausente ou inválido → `null`. */
const counterValue = (value: string | number | undefined): number | null => {
  if (value === undefined) return null;
  if (typeof value === 'string') return /^\d+$/.test(value) ? count(Number(value)) : null;
  return count(value);
};

export class YouTubeInsights implements SocialInsights {
  readonly platform = 'YOUTUBE' as const;
  /**
   * A Analytics chega com até ~72 h de atraso: cinco dias, e o upsert por dia completa o que
   * faltava (revisão da spec 10).
   */
  readonly dailyWindowDays = 5;

  async postMetrics(
    credentials: PublishCredentials,
    videoId: string,
    _format: PostFormat,
  ): Promise<PostMetricsResult> {
    const body = await this.get(credentials, 'yt_video_stats', VIDEOS_URL, 'video', {
      part: 'statistics',
      id: videoId,
    });
    const video = parse(videosSchema, body).items.find((item) => item.id === videoId);
    // Vídeo apagado (ou inacessível ao token) some de `items` (MET-01.7).
    if (!video) throw new InsightsTargetGoneError();
    const stats = video.statistics;
    return {
      views: counterValue(stats?.viewCount),
      reach: null,
      // Ausente quando o canal oculta as curtidas ou desligou os comentários.
      likes: counterValue(stats?.likeCount),
      comments: counterValue(stats?.commentCount),
      shares: null,
      saves: null,
    };
  }

  async accountMetrics(credentials: PublishCredentials, since: Date, until: Date): Promise<AccountMetrics> {
    const channelId = credentials.externalId;
    const channels = parse(
      channelsSchema,
      await this.get(credentials, 'yt_channel_stats', CHANNELS_URL, 'channel', {
        part: 'statistics',
        id: channelId,
      }),
    );
    const channel = channels.items.find((item) => item.id === channelId);
    if (!channel) throw new ProviderAuthError('ACCOUNT_UNAVAILABLE');
    const followers = channel.statistics?.hiddenSubscriberCount
      ? null
      : counterValue(channel.statistics?.subscriberCount);

    // `until` é exclusivo: o último dia pedido é o anterior a ele, no dia do Pacífico.
    const startDate = metaDate(since);
    const endDate = addDays(metaDate(until), -1);
    if (startDate > endDate) return { followers, days: [] };

    // Permissão negada só na Analytics: os inscritos já vieram da Data API e não se perdem; a coleta
    // registra `PERMISSION_MISSING` (MTY-01.3). Relatório indisponível mantém os inscritos, sem dias.
    let body: unknown;
    try {
      body = await this.get(credentials, 'yt_analytics_views', ANALYTICS_URL, 'report', {
        ids: 'channel==MINE',
        metrics: 'views',
        dimensions: 'day',
        startDate,
        endDate,
      });
    } catch (error) {
      if (error instanceof ReportUnavailableError) return { followers, days: [] };
      if (error instanceof InsightsPermissionError) return { followers, days: [], permissionMissing: true };
      throw error;
    }

    const report = parse(reportSchema, body);
    const dayColumn = report.columnHeaders.findIndex((column) => column.name === 'day');
    const viewsColumn = report.columnHeaders.findIndex((column) => column.name === 'views');
    if (dayColumn < 0 || viewsColumn < 0) throw new ProviderTemporaryError('BAD_RESPONSE');

    // Dia que ainda não chegou fica fora (sem linha): a próxima coleta o completa.
    const byDate = new Map<string, AccountDay>();
    for (const row of report.rows ?? []) {
      const date = row[dayColumn];
      if (typeof date !== 'string' || date < startDate || date > endDate) continue;
      byDate.set(date, { date, reach: null, views: count(row[viewsColumn]) });
    }
    return { followers, days: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)) };
  }

  private async get(
    credentials: PublishCredentials,
    operation: string,
    base: string,
    scope: 'video' | 'channel' | 'report',
    query: Record<string, string>,
  ): Promise<unknown> {
    const url = new URL(base);
    url.search = new URLSearchParams(query).toString();
    const response = await socialRequest({
      provider: 'GOOGLE',
      operation,
      url,
      headers: { Authorization: `Bearer ${credentials.accessToken}` },
      isRateLimit,
    });
    if (!response.ok) throw apiError(response, scope);
    return response.body;
  }
}
