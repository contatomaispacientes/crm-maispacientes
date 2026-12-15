/**
 * Métricas do Instagram pela Graph API (spec 04, seção 2). Itens ⚠ conferidos no roteiro
 * `docs/testes/metricas-sandbox.md` (tarefa 9). Desde 2025 `views` substitui `impressions`;
 * `impressions`, `plays` e `video_views` não são pedidas.
 */
import { Logger } from '@nestjs/common';
import type { PostFormat } from '@crmsociais/shared';
import { z } from '@crmsociais/shared';
import { type MetaAppConfig, MetaGraph, parse } from '../meta-graph';
import {
  type AccountDay,
  type AccountMetrics,
  count,
  insightsErrorMap,
  InsightsMetricRejectedError,
  insightsSchema,
  lifetimeValue,
  type MetricValues,
  metaDayWindows,
  type PublishCredentials,
  type SocialInsights,
  unixSeconds,
} from './social-insights';

export const IG_POST_METRICS = ['views', 'reach', 'likes', 'comments', 'shares', 'saved'] as const;
export const IG_ACCOUNT_METRICS = ['reach', 'views'] as const;

const fallbackSchema = z.object({
  like_count: z.number().optional(),
  comments_count: z.number().optional(),
  insights: insightsSchema.optional(),
});

const followersSchema = z.object({ followers_count: z.number().optional() });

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

    // `views` da conta só existe como `total_value`: uma chamada por dia da Meta.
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
        return { followers: count(profile.followers_count), days: [] };
      }
    }
    return { followers: count(profile.followers_count), days };
  }
}
