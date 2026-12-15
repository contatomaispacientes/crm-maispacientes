/**
 * Métricas do TikTok pela API v2 (spec 10, seção 2): contadores do vídeo (`video/query`, escopo
 * `video.list`) e seguidores do perfil (`user/info`, escopo `user.info.stats`). Sem alcance, sem
 * salvamentos e sem série diária da conta (`dailyWindowDays = 0`).
 */
import type { PostFormat } from '@crmsociais/shared';
import { z } from '@crmsociais/shared';
import { socialRequest, type SocialResponse } from '../http';
import { ProviderAuthError, ProviderTemporaryError } from '../social-provider';
import {
  type AccountMetrics,
  count,
  InsightsPermissionError,
  InsightsTargetGoneError,
  type MetricValues,
  type PublishCredentials,
  type SocialInsights,
} from './social-insights';

const VIDEO_QUERY_URL = 'https://open.tiktokapis.com/v2/video/query/';
const USER_INFO_URL = 'https://open.tiktokapis.com/v2/user/info/';
export const TT_VIDEO_FIELDS = 'id,view_count,like_count,comment_count,share_count';

/** Id de vídeo do TikTok: só dígitos. O `publish_id` de um vídeo privado (AGE-07.5) não é. */
const VIDEO_ID = /^\d+$/;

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
        }),
      )
      .default([]),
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

export class TikTokInsights implements SocialInsights {
  readonly platform = 'TIKTOK' as const;
  readonly dailyWindowDays = 0;

  async postMetrics(
    credentials: PublishCredentials,
    videoId: string,
    _format: PostFormat,
  ): Promise<MetricValues> {
    // Vídeo privado: não há id de vídeo para consultar (MTY-01.4).
    if (!VIDEO_ID.test(videoId)) throw new InsightsTargetGoneError();

    const url = new URL(VIDEO_QUERY_URL);
    url.search = new URLSearchParams({ fields: TT_VIDEO_FIELDS }).toString();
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
}
