/**
 * Métricas da Página do Facebook pela Graph API (spec 04, seção 2), com o token da Página. A Meta
 * desativou `post_impressions*` e `page_impressions*` em 15/11/2025; as substitutas (`*_media_view*`)
 * são itens ⚠ conferidos no roteiro `docs/testes/metricas-sandbox.md` (tarefa 9).
 */
import { Logger } from '@nestjs/common';
import type { PostFormat } from '@crmsociais/shared';
import { z } from '@crmsociais/shared';
import { type MetaAppConfig, MetaGraph, parse } from '../meta-graph';
import { parseMetaTime } from '../publishers/meta-comment';
import {
  type AccountDay,
  type AccountMetrics,
  count,
  insightsErrorMap,
  InsightsMetricRejectedError,
  insightsSchema,
  lifetimeValue,
  type MetricValues,
  metaDate,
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
      return { followers, days: [] };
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
    return { followers, days: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)) };
  }
}
