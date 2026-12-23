/**
 * Métricas do Instagram pela Graph API (spec 04, seção 2). Itens ⚠ conferidos no roteiro
 * `docs/testes/metricas-sandbox.md` (tarefa 9). Desde 2025 `views` substitui `impressions`;
 * `impressions`, `plays` e `video_views` não são pedidas. Lista de mídias e histórico diário pela
 * spec 15 (seção 2).
 */
import { Logger } from '@nestjs/common';
import type { PostFormat } from '@crmsociais/shared';
import { z } from '@crmsociais/shared';
import { type MetaAppConfig, MetaGraph, pagingSchema, parse } from '../meta-graph';
import { ProviderTemporaryError } from '../social-provider';
import {
  type AccountDay,
  type AccountHistoryDay,
  type AccountMetrics,
  type CollabInviteRead,
  collabInviteStatusOf,
  count,
  EMPTY_METRICS,
  httpsUrl,
  insightsErrorMap,
  InsightsMediaBeforeBusinessError,
  InsightsMetricRejectedError,
  insightsSchema,
  lifetimeValue,
  listErrorMap,
  type ListNativePostsOptions,
  type MetricValues,
  metaDayWindows,
  type NativePost,
  type NativePostPage,
  pageSize,
  type PublishCredentials,
  type SocialInsights,
  unixSeconds,
} from './social-insights';

export const IG_POST_METRICS = ['views', 'reach', 'likes', 'comments', 'shares', 'saved'] as const;
export const IG_ACCOUNT_METRICS = ['reach', 'views'] as const;

/** Campos da lista de mídias (spec 15, seção 2). */
export const IG_MEDIA_FIELDS =
  'id,caption,media_type,media_product_type,permalink,timestamp,thumbnail_url,media_url,like_count,comments_count';
/** Itens por página de `/{ig-user-id}/media`. */
const IG_MEDIA_PAGE_MAX = 50;

const fallbackSchema = z.object({
  like_count: z.number().optional(),
  comments_count: z.number().optional(),
  insights: insightsSchema.optional(),
});

const countsSchema = z.object({ like_count: z.number().optional(), comments_count: z.number().optional() });

const followersSchema = z.object({ followers_count: z.number().optional() });

/** `GET /{ig-media-id}/collaborators` (COL-03.1); formato a conferir no sandbox. */
const collaboratorsSchema = z.object({
  data: z.array(z.object({ username: z.string().optional(), invite_status: z.string().optional() })),
});

const mediaListSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      caption: z.string().optional(),
      media_type: z.string().optional(),
      media_product_type: z.string().optional(),
      permalink: z.string().optional(),
      timestamp: z.string(),
      thumbnail_url: z.string().optional(),
      media_url: z.string().optional(),
      like_count: z.number().optional(),
      comments_count: z.number().optional(),
    }),
  ),
  paging: pagingSchema,
});

type IgMedia = z.output<typeof mediaListSchema>['data'][number];

/** Mapa de formato da seção 2 da spec 15. Stories e anúncios ficam fora (`null`). */
export const igFormat = (media: Pick<IgMedia, 'media_type' | 'media_product_type'>): PostFormat | null => {
  const product = media.media_product_type;
  if (product === 'STORY' || product === 'AD') return null;
  if (product === 'REELS') return 'REEL';
  if (media.media_type === 'CAROUSEL_ALBUM') return 'CAROUSEL';
  if (media.media_type === 'IMAGE') return 'PHOTO';
  if (media.media_type === 'VIDEO') return 'VIDEO';
  return null;
};

/** `2026-12-01T12:00:00+0000` → milissegundos (a Meta manda o fuso sem dois-pontos). */
const parseIgTime = (value: string) => Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));

const logger = new Logger('InstagramInsights');

export class InstagramInsights implements SocialInsights {
  readonly platform = 'INSTAGRAM' as const;
  readonly dailyWindowDays = 2;
  private readonly graph: MetaGraph;

  constructor(config: MetaAppConfig) {
    // O rótulo do provedor só aparece no log das chamadas (a conta pode ter vindo dos dois logins).
    this.graph = new MetaGraph('META_FACEBOOK', config);
  }

  async postMetrics(
    credentials: PublishCredentials,
    mediaId: string,
    _format: PostFormat,
  ): Promise<MetricValues> {
    try {
      return await this.mediaInsights(credentials, mediaId);
    } catch (error) {
      if (!(error instanceof InsightsMediaBeforeBusinessError)) throw error;
    }
    // Mídia anterior à conta profissional: não há insights; ficam as contagens dos campos (spec 15).
    const media = parse(
      countsSchema,
      await this.graph.getAs(
        credentials.accessToken,
        'ig_media_counts',
        mediaId,
        { fields: 'like_count,comments_count' },
        insightsErrorMap('post', { fallback: true }),
      ),
    );
    return { ...EMPTY_METRICS, likes: count(media.like_count), comments: count(media.comments_count) };
  }

  private async mediaInsights(credentials: PublishCredentials, mediaId: string): Promise<MetricValues> {
    try {
      const body = await this.graph.getAs(
        credentials.accessToken,
        'ig_media_insights',
        `${mediaId}/insights`,
        { metric: IG_POST_METRICS.join(',') },
        insightsErrorMap('post'),
      );
      const { data } = parse(insightsSchema, body);
      return {
        views: lifetimeValue(data, 'views'),
        reach: lifetimeValue(data, 'reach'),
        likes: lifetimeValue(data, 'likes'),
        comments: lifetimeValue(data, 'comments'),
        shares: lifetimeValue(data, 'shares'),
        saves: lifetimeValue(data, 'saved'),
      };
    } catch (error) {
      if (!(error instanceof InsightsMetricRejectedError)) throw error;
      logger.warn({
        msg: 'insights_metric_rejected',
        operation: 'ig_media_insights',
        metrics: IG_POST_METRICS,
      });
    }

    // Fallback: só alcance e os campos de contagem da mídia; o resto fica nulo.
    const body = await this.graph.getAs(
      credentials.accessToken,
      'ig_media_counts',
      mediaId,
      { fields: 'like_count,comments_count,insights.metric(reach)' },
      insightsErrorMap('post', { fallback: true }),
    );
    const media = parse(fallbackSchema, body);
    return {
      views: null,
      reach: lifetimeValue(media.insights?.data ?? [], 'reach'),
      likes: count(media.like_count),
      comments: count(media.comments_count),
      shares: null,
      saves: null,
    };
  }

  async accountMetrics(credentials: PublishCredentials, since: Date, until: Date): Promise<AccountMetrics> {
    const token = credentials.accessToken;
    const userId = credentials.externalId;
    const profile = parse(
      followersSchema,
      await this.graph.getAs(
        token,
        'ig_user_followers',
        userId,
        { fields: 'followers_count' },
        insightsErrorMap('account'),
      ),
    );
    const days = await this.dailyValues(token, userId, since, until);
    return { followers: count(profile.followers_count), days };
  }

  /**
   * Histórico diário (HIS-03.4): os mesmos valores da coleta diária, dia a dia. Seguidores do
   * passado não existem na API (decisão 4 da spec 15): sempre `null`.
   */
  async accountHistory(
    credentials: PublishCredentials,
    range: { since: Date; until: Date },
  ): Promise<AccountHistoryDay[]> {
    const days = await this.dailyValues(
      credentials.accessToken,
      credentials.externalId,
      range.since,
      range.until,
    );
    return days.map((day) => ({ ...day, followers: null }));
  }

  /**
   * Convites de colaboração da mídia (COL-03.1): `GET /{ig-media-id}/collaborators`. Só voltam as
   * contas com a marcação de colaborador ligada; quem não vier fica `UNKNOWN` na coleta. Uma chamada.
   */
  async collabInvites(credentials: PublishCredentials, mediaId: string): Promise<CollabInviteRead[]> {
    const { data } = parse(
      collaboratorsSchema,
      await this.graph.getAs(
        credentials.accessToken,
        'ig_media_collaborators',
        `${mediaId}/collaborators`,
        { fields: 'id,username,invite_status' },
        insightsErrorMap('post', { fallback: true }),
      ),
    );
    return data.flatMap((item) =>
      item.username
        ? [{ username: item.username.toLowerCase(), status: collabInviteStatusOf(item.invite_status) }]
        : [],
    );
  }

  /**
   * Mídias do perfil, do mais novo ao mais velho (HIS-02.1). Só curtidas e comentários dos campos:
   * a importação busca a métrica cheia pelo `postMetrics`.
   */
  async listNativePosts(
    credentials: PublishCredentials,
    { since, cursor, limit }: ListNativePostsOptions,
  ): Promise<NativePostPage> {
    const posts: NativePost[] = [];
    let after = cursor;
    while (posts.length < limit) {
      const query: Record<string, string> = {
        fields: IG_MEDIA_FIELDS,
        limit: String(pageSize(limit, posts.length, IG_MEDIA_PAGE_MAX)),
      };
      if (after) query.after = after;
      const page = parse(
        mediaListSchema,
        await this.graph.getAs(
          credentials.accessToken,
          'ig_media_list',
          `${credentials.externalId}/media`,
          query,
          listErrorMap,
        ),
      );
      for (const media of page.data) {
        const publishedAt = parseIgTime(media.timestamp);
        if (!Number.isFinite(publishedAt)) throw new ProviderTemporaryError('BAD_RESPONSE');
        // A lista vem do mais novo ao mais velho: passou de `since`, acabou.
        if (publishedAt < since.getTime()) return { posts, nextCursor: null };
        const post = toNativePost(media, publishedAt);
        if (post) posts.push(post);
      }
      after = page.paging?.next ? (page.paging.cursors?.after ?? null) : null;
      if (!after) return { posts, nextCursor: null };
    }
    return { posts, nextCursor: after };
  }

  /**
   * Alcance e visualizações de cada dia da Meta em `[since, until)`. `views` da conta só existe como
   * `total_value`: uma chamada por dia, que já traz o alcance do mesmo dia. Métrica recusada → `[]`.
   */
  private async dailyValues(token: string, userId: string, since: Date, until: Date): Promise<AccountDay[]> {
    const days: AccountDay[] = [];
    for (const window of metaDayWindows(since, until)) {
      try {
        const body = await this.graph.getAs(
          token,
          'ig_user_insights',
          `${userId}/insights`,
          {
            metric: IG_ACCOUNT_METRICS.join(','),
            period: 'day',
            metric_type: 'total_value',
            since: unixSeconds(window.since),
            until: unixSeconds(window.until),
          },
          insightsErrorMap('account'),
        );
        const { data } = parse(insightsSchema, body);
        days.push({
          date: window.date,
          reach: lifetimeValue(data, 'reach'),
          views: lifetimeValue(data, 'views'),
        });
      } catch (error) {
        if (!(error instanceof InsightsMetricRejectedError)) throw error;
        logger.warn({
          msg: 'insights_metric_rejected',
          operation: 'ig_user_insights',
          metrics: IG_ACCOUNT_METRICS,
        });
        return [];
      }
    }
    return days;
  }
}

const toNativePost = (media: IgMedia, publishedAt: number): NativePost | null => {
  const format = igFormat(media);
  if (!format) return null;
  return {
    externalId: media.id,
    publishedAt: new Date(publishedAt),
    caption: media.caption ?? '',
    format,
    permalink: httpsUrl(media.permalink),
    // Vídeo e reel: a miniatura; imagem e carrossel: a própria imagem (a primeira, no carrossel).
    coverUrl: httpsUrl(media.media_type === 'VIDEO' ? media.thumbnail_url : media.media_url),
    metrics: { ...EMPTY_METRICS, likes: count(media.like_count), comments: count(media.comments_count) },
  };
};
