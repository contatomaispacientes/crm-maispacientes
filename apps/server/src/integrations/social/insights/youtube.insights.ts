/**
 * Métricas do YouTube (spec 10, seção 2), com o token do Google já renovado pela conexão.
 * - Post: Data API `videos?part=statistics` (1 unidade de cota); só visualizações, curtidas e
 *   comentários. Alcance, compartilhamentos e salvamentos ficam nulos (decisão 3).
 * - Conta: inscritos pela Data API (`channels?part=statistics`) e visualizações diárias pela
 *   YouTube Analytics (`reports`, `channel==MINE`), no dia do Pacífico, como a Meta.
 * - Histórico (spec 15): envios pela playlist `uploads` + `videos.list` em lote; inscritos de cada dia
 *   reconstruídos pela Analytics (`subscribersGained`/`subscribersLost`) a partir do total atual.
 * O token vai só no cabeçalho `Authorization`; `socialRequest` nunca loga URL, cabeçalho nem corpo.
 */
import type { PostFormat } from '@crmsociais/shared';
import { z } from '@crmsociais/shared';
import { socialRequest, type SocialResponse } from '../http';
import { ProviderAuthError, ProviderTemporaryError } from '../social-provider';
import {
  type AccountDay,
  type AccountHistoryDay,
  type AccountMetrics,
  addDays,
  count,
  httpsUrl,
  InsightsPermissionError,
  InsightsTargetGoneError,
  type ListNativePostsOptions,
  metaDate,
  type NativePost,
  type NativePostPage,
  pageSize,
  type PostMetricsResult,
  type PublishCredentials,
  type SocialInsights,
} from './social-insights';

const VIDEOS_URL = 'https://www.googleapis.com/youtube/v3/videos';
const CHANNELS_URL = 'https://www.googleapis.com/youtube/v3/channels';
const ANALYTICS_URL = 'https://youtubeanalytics.googleapis.com/v2/reports';
const PLAYLIST_ITEMS_URL = 'https://www.googleapis.com/youtube/v3/playlistItems';
/** Máximo da Data API por página de `playlistItems` e por lote de `videos.list`. */
const YT_PAGE_MAX = 50;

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

const uploadsSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string(),
        contentDetails: z
          .object({ relatedPlaylists: z.object({ uploads: z.string().optional() }).optional() })
          .optional(),
      }),
    )
    .default([]),
});

const playlistItemsSchema = z.object({
  items: z
    .array(
      z.object({
        contentDetails: z.object({ videoId: z.string(), videoPublishedAt: z.string().optional() }),
      }),
    )
    .default([]),
  nextPageToken: z.string().optional(),
});

const thumbnailSchema = z.object({ url: z.string(), width: z.number().optional() });

const videoDetailsSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string(),
        snippet: z.object({
          publishedAt: z.string(),
          title: z.string().optional(),
          description: z.string().optional(),
          liveBroadcastContent: z.string().optional(),
          thumbnails: z.record(z.string(), thumbnailSchema).optional(),
        }),
        statistics: z.object({ viewCount: counter, likeCount: counter, commentCount: counter }).optional(),
        status: z.object({ privacyStatus: z.string().optional() }).optional(),
      }),
    )
    .default([]),
});

type VideoDetails = z.output<typeof videoDetailsSchema>['items'][number];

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

  /**
   * Envios do canal, do mais novo ao mais velho (HIS-02.1), com as contagens do `videos.list`
   * (HIS-03.1). Só vídeos públicos: privados, não listados e transmissões futuras ou ao vivo ficam fora.
   * `cursor` = `pageToken` da playlist de envios.
   */
  async listNativePosts(
    credentials: PublishCredentials,
    { since, cursor, limit }: ListNativePostsOptions,
  ): Promise<NativePostPage> {
    const uploads = await this.uploadsPlaylist(credentials);
    const posts: NativePost[] = [];
    let pageToken = cursor;
    while (posts.length < limit) {
      const query: Record<string, string> = {
        part: 'contentDetails',
        playlistId: uploads,
        maxResults: String(pageSize(limit, posts.length, YT_PAGE_MAX)),
      };
      if (pageToken) query.pageToken = pageToken;
      const page = parse(
        playlistItemsSchema,
        await this.get(credentials, 'yt_playlist_items', PLAYLIST_ITEMS_URL, 'channel', query),
      );
      const ids = page.items.map((item) => item.contentDetails.videoId);
      const details = await this.videoDetails(credentials, ids);
      for (const id of ids) {
        const video = details.get(id);
        // Sumiu entre as duas chamadas, ou não é visível ao token.
        if (!video) continue;
        const publishedAt = Date.parse(video.snippet.publishedAt);
        if (!Number.isFinite(publishedAt)) throw new ProviderTemporaryError('BAD_RESPONSE');
        // A playlist de envios vem do mais novo ao mais velho: passou de `since`, acabou.
        if (publishedAt < since.getTime()) return { posts, nextCursor: null };
        if (!isPublicVideo(video)) continue;
        posts.push(toNativePost(video, publishedAt));
      }
      pageToken = page.nextPageToken ?? null;
      if (!pageToken || ids.length === 0) return { posts, nextCursor: null };
    }
    return { posts, nextCursor: pageToken };
  }

  /**
   * Histórico diário (HIS-03.4, HIS-03.5): visualizações e inscritos de cada dia do Pacífico em
   * `[since, until)`. Inscritos do dia D = total atual − saldo (ganhos − perdas) dos dias depois de D,
   * até o último dia que a Analytics tem. Total oculto → inscritos nulos. Analytics sem permissão
   * → `InsightsPermissionError` (a importação fica `PARTIAL`); relatório indisponível → `[]`.
   */
  async accountHistory(
    credentials: PublishCredentials,
    range: { since: Date; until: Date },
  ): Promise<AccountHistoryDay[]> {
    const total = await this.subscribers(credentials);
    const startDate = metaDate(range.since);
    const endDate = addDays(metaDate(range.until), -1);
    if (startDate > endDate) return [];

    // O saldo vai até hoje: os dias depois de `until` também separam o total atual do passado.
    const today = metaDate(new Date());
    let body: unknown;
    try {
      body = await this.get(credentials, 'yt_analytics_history', ANALYTICS_URL, 'report', {
        ids: 'channel==MINE',
        metrics: 'views,subscribersGained,subscribersLost',
        dimensions: 'day',
        startDate,
        endDate: today > endDate ? today : endDate,
        sort: 'day',
      });
    } catch (error) {
      if (error instanceof ReportUnavailableError) return [];
      throw error;
    }

    const report = parse(reportSchema, body);
    const column = (name: string) => report.columnHeaders.findIndex((header) => header.name === name);
    const [dayColumn, viewsColumn, gainedColumn, lostColumn] = [
      column('day'),
      column('views'),
      column('subscribersGained'),
      column('subscribersLost'),
    ];
    if (dayColumn < 0 || viewsColumn < 0 || gainedColumn < 0 || lostColumn < 0) {
      throw new ProviderTemporaryError('BAD_RESPONSE');
    }

    // Dia sem linha (ainda não processado) entra com saldo zero: a Analytics não o conhece.
    const rows = (report.rows ?? [])
      .flatMap((row) => {
        const date = row[dayColumn];
        if (typeof date !== 'string') return [];
        const net = (numeric(row[gainedColumn]) ?? 0) - (numeric(row[lostColumn]) ?? 0);
        return [{ date, views: count(row[viewsColumn]), net }];
      })
      .sort((a, b) => b.date.localeCompare(a.date));

    // Do dia mais novo ao mais velho: o total no fim do dia D é o total depois de D menos o saldo de D+1….
    const days: AccountHistoryDay[] = [];
    let after = total;
    for (const row of rows) {
      if (row.date >= startDate && row.date <= endDate) {
        days.push({
          date: row.date,
          reach: null,
          views: row.views,
          followers: after === null ? null : Math.max(0, after),
        });
      }
      if (after !== null) after -= row.net;
    }
    return days.reverse();
  }

  /** Inscritos atuais do canal; ocultos → `null`. */
  private async subscribers(credentials: PublishCredentials): Promise<number | null> {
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
    return channel.statistics?.hiddenSubscriberCount
      ? null
      : counterValue(channel.statistics?.subscriberCount);
  }

  /** Playlist de envios do canal (`contentDetails.relatedPlaylists.uploads`). */
  private async uploadsPlaylist(credentials: PublishCredentials): Promise<string> {
    const channelId = credentials.externalId;
    const channels = parse(
      uploadsSchema,
      await this.get(credentials, 'yt_channel_uploads', CHANNELS_URL, 'channel', {
        part: 'contentDetails',
        id: channelId,
      }),
    );
    const uploads = channels.items.find((item) => item.id === channelId)?.contentDetails?.relatedPlaylists
      ?.uploads;
    if (!uploads) throw new ProviderAuthError('ACCOUNT_UNAVAILABLE');
    return uploads;
  }

  /** `videos.list` em um lote (até 50 ids, 1 unidade de cota). */
  private async videoDetails(
    credentials: PublishCredentials,
    ids: string[],
  ): Promise<Map<string, VideoDetails>> {
    if (ids.length === 0) return new Map();
    const body = await this.get(credentials, 'yt_video_details', VIDEOS_URL, 'channel', {
      part: 'snippet,statistics,status',
      id: ids.join(','),
      maxResults: String(YT_PAGE_MAX),
    });
    return new Map(parse(videoDetailsSchema, body).items.map((item) => [item.id, item]));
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

/** Número do relatório da Analytics (inteiro, pode ser zero). */
const numeric = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null;

const isPublicVideo = (video: VideoDetails) =>
  (video.status?.privacyStatus ?? 'public') === 'public' &&
  video.snippet.liveBroadcastContent !== 'upcoming' &&
  video.snippet.liveBroadcastContent !== 'live';

/** A maior miniatura do snippet (por largura). */
const largestThumbnail = (video: VideoDetails): string | null => {
  const thumbnails = Object.values(video.snippet.thumbnails ?? {});
  thumbnails.sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
  return httpsUrl(thumbnails[0]?.url);
};

/** O publisher manda a legenda como descrição e o título à parte: no histórico, os dois juntos. */
const captionOf = (video: VideoDetails) =>
  [video.snippet.title?.trim(), video.snippet.description?.trim()].filter(Boolean).join('\n\n');

const toNativePost = (video: VideoDetails, publishedAt: number): NativePost => ({
  externalId: video.id,
  publishedAt: new Date(publishedAt),
  caption: captionOf(video),
  format: 'VIDEO',
  permalink: `https://www.youtube.com/watch?v=${encodeURIComponent(video.id)}`,
  coverUrl: largestThumbnail(video),
  metrics: {
    views: counterValue(video.statistics?.viewCount),
    reach: null,
    likes: counterValue(video.statistics?.likeCount),
    comments: counterValue(video.statistics?.commentCount),
    shares: null,
    saves: null,
  },
});
