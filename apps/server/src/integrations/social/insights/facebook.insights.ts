/**
 * Métricas da Página do Facebook pela Graph API (spec 04, seção 2), com o token da Página. A Meta
 * desativou `post_impressions*` e `page_impressions*` em 15/11/2025; as substitutas (`*_media_view*`)
 * são itens ⚠ conferidos no roteiro `docs/testes/metricas-sandbox.md` (tarefa 9). Lista de posts
 * publicados e histórico diário pela spec 15 (seção 2).
 */
import { Logger } from '@nestjs/common';
import type { PostFormat } from '@crmsociais/shared';
import { z } from '@crmsociais/shared';
import { type MetaAppConfig, MetaGraph, pagingSchema, parse } from '../meta-graph';
import { parseMetaTime } from '../publishers/meta-comment';
import { ProviderTemporaryError } from '../social-provider';
import {
  type AccountDay,
  type AccountHistoryDay,
  type AccountMetrics,
  count,
  httpsUrl,
  insightsErrorMap,
  InsightsMetricRejectedError,
  insightsSchema,
  lifetimeValue,
  listErrorMap,
  type ListNativePostsOptions,
  metaDate,
  metaRangeWindows,
  type MetricValues,
  type NativePost,
  type NativePostPage,
  pageSize,
  type PublishCredentials,
  type SocialInsights,
  unixSeconds,
} from './social-insights';

export const FB_POST_METRICS = ['post_media_view', 'post_total_media_view_unique'] as const;
export const FB_PAGE_METRICS = ['page_total_media_view_unique', 'page_media_view'] as const;

/** Contagens do post, sem trazer as reações e os comentários em si (`limit(0)`). */
const COUNT_FIELDS = 'shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)';

const summarySchema = z.object({ summary: z.object({ total_count: z.number().optional() }).optional() });

const postSchema = z.object({
  id: z.string(),
  shares: z.object({ count: z.number().optional() }).optional(),
  reactions: summarySchema.optional(),
  comments: summarySchema.optional(),
  insights: insightsSchema.optional(),
});

const followersSchema = z.object({ followers_count: z.number().optional() });

/** Campos da lista de posts publicados (spec 15, seção 2); `type` ajuda quando `media_type` falta. */
/**
 * O `target{id}` do anexo é o id do objeto (o vídeo de um post de vídeo): o publisher grava esse id
 * quando publica pelo `/{page}/videos`, então ele vira id alternativo do post (HIS-02.2).
 */
export const FB_POST_LIST_FIELDS =
  'id,message,created_time,permalink_url,full_picture,attachments{media_type,type,target{id}}';
/** Itens por página de `/{page-id}/published_posts`. */
const FB_POST_PAGE_MAX = 50;
/** Janela máxima por chamada do histórico diário da Página. */
const FB_HISTORY_WINDOW_DAYS = 30;

const postListSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      message: z.string().optional(),
      created_time: z.string(),
      permalink_url: z.string().optional(),
      full_picture: z.string().optional(),
      attachments: z
        .object({
          data: z.array(
            z.object({
              media_type: z.string().optional(),
              type: z.string().optional(),
              target: z.object({ id: z.string().optional() }).optional(),
            }),
          ),
        })
        .optional(),
    }),
  ),
  paging: pagingSchema,
});

type FbPost = z.output<typeof postListSchema>['data'][number];

const FB_FORMATS: Record<string, PostFormat> = {
  photo: 'PHOTO',
  cover_photo: 'PHOTO',
  profile_media: 'PHOTO',
  video: 'VIDEO',
  video_inline: 'VIDEO',
  video_autoplay: 'VIDEO',
  album: 'CAROUSEL',
  share: 'LINK',
  link: 'LINK',
};

/** Mapa de formato da seção 2 da spec 15: pelo primeiro anexo; sem anexo (ou desconhecido) é texto. */
export const fbFormat = (post: Pick<FbPost, 'attachments'>): PostFormat => {
  const attachment = post.attachments?.data[0];
  if (!attachment) return 'TEXT';
  return FB_FORMATS[attachment.media_type ?? ''] ?? FB_FORMATS[attachment.type ?? ''] ?? 'TEXT';
};

const logger = new Logger('FacebookInsights');

export class FacebookInsights implements SocialInsights {
  readonly platform = 'FACEBOOK' as const;
  readonly dailyWindowDays = 2;
  private readonly graph: MetaGraph;

  constructor(config: MetaAppConfig) {
    this.graph = new MetaGraph('META_FACEBOOK', config);
  }

  async postMetrics(
    credentials: PublishCredentials,
    postId: string,
    _format: PostFormat,
  ): Promise<MetricValues> {
    let body: unknown;
    try {
      body = await this.graph.getAs(
        credentials.accessToken,
        'fb_post_insights',
        postId,
        { fields: `${COUNT_FIELDS},insights.metric(${FB_POST_METRICS.join(',')})` },
        insightsErrorMap('post'),
      );
    } catch (error) {
      if (!(error instanceof InsightsMetricRejectedError)) throw error;
      logger.warn({
        msg: 'insights_metric_rejected',
        operation: 'fb_post_insights',
        metrics: FB_POST_METRICS,
      });
      // Fallback: só os campos de contagem; visualizações e alcance ficam nulos.
      body = await this.graph.getAs(
        credentials.accessToken,
        'fb_post_counts',
        postId,
        { fields: COUNT_FIELDS },
        insightsErrorMap('post', { fallback: true }),
      );
    }
    const post = parse(postSchema, body);
    const insights = post.insights?.data ?? [];
    return {
      views: lifetimeValue(insights, 'post_media_view'),
      reach: lifetimeValue(insights, 'post_total_media_view_unique'),
      likes: count(post.reactions?.summary?.total_count),
      comments: count(post.comments?.summary?.total_count),
      // A Meta omite `shares` quando o post nunca foi compartilhado (⚠ conferir).
      shares: count(post.shares?.count ?? 0),
      saves: null,
    };
  }

  async accountMetrics(credentials: PublishCredentials, since: Date, until: Date): Promise<AccountMetrics> {
    const token = credentials.accessToken;
    const pageId = credentials.externalId;
    const page = parse(
      followersSchema,
      await this.graph.getAs(
        token,
        'fb_page_followers',
        pageId,
        { fields: 'followers_count' },
        insightsErrorMap('account'),
      ),
    );
    const followers = count(page.followers_count);

    const days = await this.pageDays(token, pageId, since, until);
    return { followers, days: days ?? [] };
  }

  /**
   * Histórico diário (HIS-03.4): as métricas diárias da coleta em janelas de 30 dias. Seguidores do
   * passado não existem na API (decisão 4 da spec 15): sempre `null`.
   */
  async accountHistory(
    credentials: PublishCredentials,
    range: { since: Date; until: Date },
  ): Promise<AccountHistoryDay[]> {
    const days: AccountHistoryDay[] = [];
    for (const window of metaRangeWindows(range.since, range.until, FB_HISTORY_WINDOW_DAYS)) {
      const part = await this.pageDays(
        credentials.accessToken,
        credentials.externalId,
        window.since,
        window.until,
      );
      // Métrica recusada vale para todas as janelas: sem histórico.
      if (!part) return [];
      for (const day of part) days.push({ ...day, followers: null });
    }
    return days;
  }

  /** Posts publicados pela Página, do mais novo ao mais velho (HIS-02.1). Métricas pelo `postMetrics`. */
  async listNativePosts(
    credentials: PublishCredentials,
    { since, cursor, limit }: ListNativePostsOptions,
  ): Promise<NativePostPage> {
    const posts: NativePost[] = [];
    let after = cursor;
    // Sem o parâmetro `since` da Meta: com ele a paginação vira por tempo e some o cursor `after`.
    while (posts.length < limit) {
      const query: Record<string, string> = {
        fields: FB_POST_LIST_FIELDS,
        limit: String(pageSize(limit, posts.length, FB_POST_PAGE_MAX)),
      };
      if (after) query.after = after;
      const page = parse(
        postListSchema,
        await this.graph.getAs(
          credentials.accessToken,
          'fb_published_posts',
          `${credentials.externalId}/published_posts`,
          query,
          listErrorMap,
        ),
      );
      for (const post of page.data) {
        const publishedAt = parseMetaTime(post.created_time);
        if (!Number.isFinite(publishedAt)) throw new ProviderTemporaryError('BAD_RESPONSE');
        // A lista vem do mais novo ao mais velho: passou de `since`, acabou.
        if (publishedAt < since.getTime()) return { posts, nextCursor: null };
        posts.push(toNativePost(post, publishedAt));
      }
      after = page.paging?.next ? (page.paging.cursors?.after ?? null) : null;
      if (!after) return { posts, nextCursor: null };
    }
    return { posts, nextCursor: after };
  }

  /** Alcance e visualizações por dia da Meta em `[since, until)`; `null` se a Meta recusou as métricas. */
  private async pageDays(
    token: string,
    pageId: string,
    since: Date,
    until: Date,
  ): Promise<AccountDay[] | null> {
    let body: unknown;
    try {
      body = await this.graph.getAs(
        token,
        'fb_page_insights',
        `${pageId}/insights`,
        {
          metric: FB_PAGE_METRICS.join(','),
          period: 'day',
          since: unixSeconds(since),
          until: unixSeconds(until),
        },
        insightsErrorMap('account'),
      );
    } catch (error) {
      if (!(error instanceof InsightsMetricRejectedError)) throw error;
      logger.warn({
        msg: 'insights_metric_rejected',
        operation: 'fb_page_insights',
        metrics: FB_PAGE_METRICS,
      });
      return null;
    }

    // Série com `end_time` no fim de cada dia (meia-noite do Pacífico): o dia é o anterior a ele.
    const byDate = new Map<string, AccountDay>();
    for (const item of parse(insightsSchema, body).data) {
      const key =
        item.name === 'page_total_media_view_unique'
          ? 'reach'
          : item.name === 'page_media_view'
            ? 'views'
            : null;
      if (!key) continue;
      for (const point of item.values ?? []) {
        const end = parseMetaTime(point.end_time);
        if (!Number.isFinite(end)) continue;
        const date = metaDate(new Date(end - 1000));
        const day = byDate.get(date) ?? { date, reach: null, views: null };
        day[key] = count(point.value);
        byDate.set(date, day);
      }
    }
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  }
}

/** Ids dos objetos anexados que não são o próprio post (HIS-02.2). */
const aliasIdsOf = (post: FbPost): string[] => [
  ...new Set(
    (post.attachments?.data ?? [])
      .map((attachment) => attachment.target?.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0 && id !== post.id),
  ),
];

function toNativePost(post: FbPost, publishedAt: number): NativePost {
  const aliasIds = aliasIdsOf(post);
  return {
    externalId: post.id,
    ...(aliasIds.length > 0 && { aliasIds }),
    publishedAt: new Date(publishedAt),
    caption: post.message ?? '',
    format: fbFormat(post),
    permalink: httpsUrl(post.permalink_url),
    coverUrl: httpsUrl(post.full_picture),
    // As contagens vêm do `postMetrics` na importação.
    metrics: null,
  };
}
