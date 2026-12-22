/**
 * Métricas do TikTok pela API v2 (spec 10, seção 2): contadores do vídeo (`video/query`, escopo
 * `video.list`) e seguidores do perfil (`user/info`, escopo `user.info.stats`). Sem alcance, sem
 * salvamentos e sem série diária da conta (`dailyWindowDays = 0`). Lista de vídeos do histórico
 * (`video/list`) pela spec 15, seção 2.
 */
import type { PostFormat } from '@crmsociais/shared';
import { z } from '@crmsociais/shared';
import { socialRequest, type SocialResponse } from '../http';
import { ProviderAuthError, ProviderTemporaryError } from '../social-provider';
import {
  type AccountHistoryDay,
  type AccountMetrics,
  count,
  httpsUrl,
  InsightsPermissionError,
  InsightsTargetGoneError,
  type ListNativePostsOptions,
  type MetricValues,
  type NativePost,
  type NativePostPage,
  pageSize,
  type PostMetricsResult,
  type PostMetricsTarget,
  type PublishCredentials,
  type SocialInsights,
} from './social-insights';

const VIDEO_QUERY_URL = 'https://open.tiktokapis.com/v2/video/query/';
const VIDEO_LIST_URL = 'https://open.tiktokapis.com/v2/video/list/';
const USER_INFO_URL = 'https://open.tiktokapis.com/v2/user/info/';
const STATUS_URL = 'https://open.tiktokapis.com/v2/post/publish/status/fetch/';
export const TT_VIDEO_FIELDS = 'id,view_count,like_count,comment_count,share_count';
/** Na primeira coleta de um `publish_id`, o link do vídeo também (o username não fica guardado). */
const TT_RESOLVE_FIELDS = `${TT_VIDEO_FIELDS},share_url`;

/** Campos da lista de vídeos (spec 15, seção 2). */
export const TT_LIST_FIELDS =
  'id,create_time,video_description,title,share_url,cover_image_url,view_count,like_count,comment_count,share_count';
/** Máximo da API por página de `video/list`. */
const TT_LIST_PAGE_MAX = 20;

/**
 * Id de vídeo do TikTok: só dígitos. Quando o `PUBLISH_COMPLETE` vem sem id público (vídeo privado,
 * ou ainda em moderação), o motor guarda o `publish_id` (AGE-07.5), que não é.
 */
const VIDEO_ID = /^\d+$/;

/** O id guardado já é o id público do vídeo (e não um `publish_id` à espera da moderação). */
export const isTikTokVideoId = (externalId: string): boolean => VIDEO_ID.test(externalId);

const envelope = z.object({ error: z.object({ code: z.string() }).optional() });

const videoQuerySchema = z.object({
  data: z.object({
    videos: z
      .array(
        z.object({
          id: z.union([z.string(), z.number()]),
          view_count: z.number().optional(),
          like_count: z.number().optional(),
          comment_count: z.number().optional(),
          share_count: z.number().optional(),
          share_url: z.string().optional(),
        }),
      )
      .default([]),
  }),
});

const videoListSchema = z.object({
  data: z.object({
    videos: z
      .array(
        z.object({
          id: z.union([z.string(), z.number()]),
          create_time: z.number(),
          video_description: z.string().optional(),
          title: z.string().optional(),
          share_url: z.string().optional(),
          cover_image_url: z.string().optional(),
          view_count: z.number().optional(),
          like_count: z.number().optional(),
          comment_count: z.number().optional(),
          share_count: z.number().optional(),
        }),
      )
      .default([]),
    cursor: z.union([z.number(), z.string()]).optional(),
    has_more: z.boolean().optional(),
  }),
});

type TikTokListedVideo = z.output<typeof videoListSchema>['data']['videos'][number];

const statusSchema = z.object({
  data: z.object({
    status: z.string(),
    /** Grafia da API. Vazio enquanto o vídeo não é público. */
    publicaly_available_post_id: z.array(z.union([z.string(), z.number()])).optional(),
  }),
});

const userInfoSchema = z.object({
  data: z.object({ user: z.object({ follower_count: z.number().optional() }) }),
});

const parse = <T extends z.ZodType>(schema: T, body: unknown): z.output<T> => {
  const result = schema.safeParse(body);
  if (!result.success) throw new ProviderTemporaryError('BAD_RESPONSE');
  return result.data;
};

const errorCode = (body: unknown) => envelope.safeParse(body).data?.error?.code;

const isRateLimit = ({ body }: SocialResponse) => errorCode(body) === 'rate_limit_exceeded';

/**
 * Erros da coleta (seção 2). Ao contrário da conexão e da publicação, escopo negado **não** vira
 * reconexão: a publicação segue e a conta só ganha o alerta de permissão (MTY-01.3). Limite (corpo
 * ou 429) e 5xx já saem do `socialRequest` como `ProviderTemporaryError`.
 */
function apiError(status: number, code: string | undefined): Error {
  // As credenciais vêm renovadas do `GrantTokensService`: token recusado aqui é revogado.
  if (code === 'access_token_invalid') return new ProviderAuthError('TOKEN_REVOKED');
  if (code === 'scope_not_authorized' || code === 'scope_permission_missed') {
    return new InsightsPermissionError();
  }
  if (status === 401) return new ProviderAuthError('AUTH_ERROR');
  return new ProviderTemporaryError('BAD_RESPONSE');
}

const check = (response: SocialResponse) => {
  const code = errorCode(response.body);
  if (!response.ok || (code && code !== 'ok')) throw apiError(response.status, code);
};

/** Só um link `https` do próprio TikTok, sem os parâmetros de rastreio do `share_url`. */
const permalinkOf = (shareUrl: string | undefined): string | null => {
  if (!shareUrl) return null;
  try {
    const url = new URL(shareUrl);
    const host = url.hostname;
    if (url.protocol !== 'https:' || (host !== 'tiktok.com' && !host.endsWith('.tiktok.com'))) return null;
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
};

export class TikTokInsights implements SocialInsights {
  readonly platform = 'TIKTOK' as const;
  readonly dailyWindowDays = 0;

  async postMetrics(
    credentials: PublishCredentials,
    externalId: string,
    _format: PostFormat,
    target?: PostMetricsTarget,
  ): Promise<PostMetricsResult> {
    if (VIDEO_ID.test(externalId)) return this.video(credentials, externalId, TT_VIDEO_FIELDS);
    // Vídeo privado: não há id de vídeo nem métricas; não chama a rede (MTY-01.4).
    if (target?.privateVideo) throw new InsightsTargetGoneError();
    // `publish_id` de vídeo não privado: o id público chega depois da moderação.
    const videoId = await this.publicVideoId(credentials, externalId);
    const { share_url: shareUrl, ...values } = await this.video(credentials, videoId, TT_RESOLVE_FIELDS);
    return { ...values, resolved: { externalId: videoId, permalink: permalinkOf(shareUrl) } };
  }

  /** Id público do vídeo pelo status do `publish_id`, como a verificação do publisher. */
  private async publicVideoId(credentials: PublishCredentials, publishId: string): Promise<string> {
    const response = await socialRequest({
      provider: 'TIKTOK',
      operation: 'tt_publish_status',
      url: STATUS_URL,
      method: 'POST',
      headers: { Authorization: `Bearer ${credentials.accessToken}` },
      json: { publish_id: publishId },
      keepLargeIntegers: true,
      isRateLimit,
    });
    check(response);
    const status = parse(statusSchema, response.body).data;
    // A publicação falhou depois de concluída (removido na moderação): não há o que coletar.
    if (status.status === 'FAILED') throw new InsightsTargetGoneError();
    const postId = status.publicaly_available_post_id?.[0];
    // Ainda sem id público (moderação): nova tentativa pela escada normal (MET-01.4).
    if (status.status !== 'PUBLISH_COMPLETE' || postId === undefined) {
      throw new ProviderTemporaryError('BAD_RESPONSE');
    }
    const id = String(postId);
    if (!VIDEO_ID.test(id)) throw new ProviderTemporaryError('BAD_RESPONSE');
    return id;
  }

  private async video(
    credentials: PublishCredentials,
    videoId: string,
    fields: string,
  ): Promise<MetricValues & { share_url?: string }> {
    const url = new URL(VIDEO_QUERY_URL);
    url.search = new URLSearchParams({ fields }).toString();
    const response = await socialRequest({
      provider: 'TIKTOK',
      operation: 'tt_video_query',
      url,
      method: 'POST',
      headers: { Authorization: `Bearer ${credentials.accessToken}` },
      json: { filters: { video_ids: [videoId] } },
      keepLargeIntegers: true,
      isRateLimit,
    });
    check(response);

    const video = parse(videoQuerySchema, response.body).data.videos.find((v) => String(v.id) === videoId);
    // Fora da resposta = apagado, ou de outro perfil (MET-01.7).
    if (!video) throw new InsightsTargetGoneError();
    return {
      views: count(video.view_count),
      reach: null,
      likes: count(video.like_count),
      comments: count(video.comment_count),
      shares: count(video.share_count),
      // A API pública não expõe `collect_count` (⚠ seção 2).
      saves: null,
      ...(fields === TT_RESOLVE_FIELDS ? { share_url: video.share_url } : {}),
    };
  }

  async accountMetrics(credentials: PublishCredentials, _since: Date, _until: Date): Promise<AccountMetrics> {
    const url = new URL(USER_INFO_URL);
    url.search = new URLSearchParams({ fields: 'follower_count' }).toString();
    const response = await socialRequest({
      provider: 'TIKTOK',
      operation: 'tt_user_stats',
      url,
      headers: { Authorization: `Bearer ${credentials.accessToken}` },
      isRateLimit,
    });
    check(response);
    const user = parse(userInfoSchema, response.body).data.user;
    // O TikTok não dá alcance nem visualizações diárias da conta (decisão 4).
    return { followers: count(user.follower_count), days: [] };
  }

  /** O TikTok não dá alcance, visualizações nem seguidores de dias passados (decisão 4 da spec 15). */
  accountHistory(
    _credentials: PublishCredentials,
    _range: { since: Date; until: Date },
  ): Promise<AccountHistoryDay[]> {
    return Promise.resolve([]);
  }

  /** Vídeos do perfil, do mais novo ao mais velho, com os contadores da própria lista (HIS-02.1, HIS-03.1). */
  async listNativePosts(
    credentials: PublishCredentials,
    { since, cursor, limit }: ListNativePostsOptions,
  ): Promise<NativePostPage> {
    const posts: NativePost[] = [];
    let next = cursor;
    const url = new URL(VIDEO_LIST_URL);
    url.search = new URLSearchParams({ fields: TT_LIST_FIELDS }).toString();
    while (posts.length < limit) {
      const response = await socialRequest({
        provider: 'TIKTOK',
        operation: 'tt_video_list',
        url,
        method: 'POST',
        headers: { Authorization: `Bearer ${credentials.accessToken}` },
        json: {
          max_count: pageSize(limit, posts.length, TT_LIST_PAGE_MAX),
          ...(next ? { cursor: Number(next) } : {}),
        },
        keepLargeIntegers: true,
        isRateLimit,
      });
      check(response);
      const page = parse(videoListSchema, response.body).data;
      for (const video of page.videos) {
        const publishedAt = video.create_time * 1000;
        // A lista vem do mais novo ao mais velho: passou de `since`, acabou.
        if (publishedAt < since.getTime()) return { posts, nextCursor: null };
        posts.push(toNativePost(video, publishedAt));
      }
      next = page.has_more && page.cursor !== undefined ? String(page.cursor) : null;
      if (!next || page.videos.length === 0) return { posts, nextCursor: null };
    }
    return { posts, nextCursor: next };
  }
}

const toNativePost = (video: TikTokListedVideo, publishedAt: number): NativePost => ({
  externalId: String(video.id),
  publishedAt: new Date(publishedAt),
  caption: video.video_description || video.title || '',
  format: 'VIDEO',
  permalink: permalinkOf(video.share_url),
  coverUrl: httpsUrl(video.cover_image_url),
  metrics: {
    views: count(video.view_count),
    reach: null,
    likes: count(video.like_count),
    comments: count(video.comment_count),
    shares: count(video.share_count),
    saves: null,
  },
});
