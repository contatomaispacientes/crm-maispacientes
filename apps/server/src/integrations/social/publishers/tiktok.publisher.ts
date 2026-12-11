/**
 * Publicação no TikTok pelo Content Posting API, Direct Post (AGE-07.3). `creator_info` dá as
 * privacidades e a duração máxima da conta (Regra 6.3); `init` com `FILE_UPLOAD` devolve o
 * `publish_id` e o endereço de upload; o vídeo sobe em partes lidas do nosso storage (AGE-07.6) e a
 * consulta de status acompanha até `PUBLISH_COMPLETE`. O ponto sem volta é o fim do upload (Regra
 * 7b): `markSendStarted` vem logo antes da última parte, com o `publish_id` já gravado.
 */
import { type PostFailureMessageKey, type PostIssue, validateTarget, z } from '@crmsociais/shared';
import { socialRequest, type SocialResponse } from '../http';
import { ProviderAuthError, ProviderTemporaryError } from '../social-provider';
import {
  PublishUncertainError,
  type PublishContext,
  type PublishCredentials,
  type PublishMedia,
  type PublishResult,
  type PublishState,
  type PublishTarget,
  ProviderRejectedError,
  type SocialPublisher,
  type VerifyContext,
  type VerifyResult,
} from './social-publisher';

const CREATOR_INFO_URL = 'https://open.tiktokapis.com/v2/post/publish/creator_info/query/';
const INIT_URL = 'https://open.tiktokapis.com/v2/post/publish/video/init/';
const STATUS_URL = 'https://open.tiktokapis.com/v2/post/publish/status/fetch/';

const MB = 1024 * 1024;
/** Partes de 5 a 64 MB; abaixo de 5 MB o vídeo sobe inteiro. A última leva o resto (até 128 MB). */
const MIN_CHUNK = 5 * MB;
const MAX_CHUNK = 64 * MB;
export const TIKTOK_CHUNK_BYTES = 10 * MB;
/** Uma parte de 10 a 20 MB pode demorar mais que o timeout padrão das chamadas. */
const UPLOAD_TIMEOUT_MS = 120_000;

/** Estado guardado (cifrado) em `publish_state_enc`. */
export interface TikTokState extends PublishState {
  /** Gravado logo depois do `init`, antes do upload: é por ele que a verificação acha o vídeo. */
  publishId?: string;
  /** Para montar o link do vídeo (`creator_username` do `creator_info`). */
  username?: string;
}

const envelope = z.object({ error: z.object({ code: z.string() }).optional() });

const creatorInfoSchema = z.object({
  data: z.object({
    creator_username: z.string().optional(),
    privacy_level_options: z.array(z.string()),
    comment_disabled: z.boolean().optional(),
    duet_disabled: z.boolean().optional(),
    stitch_disabled: z.boolean().optional(),
    max_video_post_duration_sec: z.number().positive().optional(),
  }),
});
type CreatorInfo = z.output<typeof creatorInfoSchema>['data'];

const initSchema = z.object({
  data: z.object({ publish_id: z.string().min(1), upload_url: z.url() }),
});

const statusSchema = z.object({
  data: z.object({
    status: z.string(),
    fail_reason: z.string().optional(),
    /** Grafia da API. Vazio quando o vídeo não é público (`SELF_ONLY`) ou ainda está em moderação. */
    publicaly_available_post_id: z.array(z.union([z.string(), z.number()])).optional(),
  }),
});
type PublishStatus = z.output<typeof statusSchema>['data'];

const parse = <T extends z.ZodType>(schema: T, body: unknown): z.output<T> => {
  const result = schema.safeParse(body);
  if (!result.success) throw new ProviderTemporaryError('BAD_RESPONSE');
  return result.data;
};

const isRateLimit = ({ body }: SocialResponse) =>
  envelope.safeParse(body).data?.error?.code === 'rate_limit_exceeded';

const rejected = (kind: 'CONTENT' | 'MEDIA', key: PostFailureMessageKey) => () =>
  new ProviderRejectedError(kind, key);

/** `error.code` das chamadas da publicação. O que não está aqui segue a regra geral (`apiError`). */
const CODES: Record<string, () => Error> = {
  access_token_invalid: () => new ProviderAuthError('TOKEN_REVOKED'),
  scope_not_authorized: () => new ProviderAuthError('PERMISSION_REMOVED'),
  scope_permission_missed: () => new ProviderAuthError('PERMISSION_REMOVED'),
  privacy_level_option_mismatch: rejected('CONTENT', 'PRIVACY_NOT_ALLOWED'),
  // App sem auditoria: só vídeos `SELF_ONLY`, em contas privadas.
  unaudited_client_can_only_post_to_private_accounts: rejected('CONTENT', 'PRIVACY_NOT_ALLOWED'),
  spam_risk_too_many_posts: rejected('CONTENT', 'DAILY_LIMIT_REACHED'),
  spam_risk_user_banned_from_posting: rejected('CONTENT', 'SPAM_SUSPECTED'),
  invalid_param: rejected('CONTENT', 'VALIDATION_FAILED'),
  // Cota diária de usuários publicando pelo app: passa no dia seguinte (como a cota do YouTube).
  reached_active_user_cap: () => new ProviderTemporaryError('RATE_LIMITED'),
};

function apiError(status: number, code: string | undefined): Error {
  const mapped = code ? CODES[code] : undefined;
  if (mapped) return mapped();
  if (status === 401 || status === 403) return new ProviderAuthError('AUTH_ERROR');
  return new ProviderTemporaryError(status >= 500 ? 'SERVER_ERROR' : 'BAD_RESPONSE');
}

/** `fail_reason` do status `FAILED`, quando a publicação termina sem o vídeo. */
const FAIL_REASONS: Record<string, () => Error> = {
  file_format_check_failed: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'),
  picture_size_check_failed: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'),
  frame_rate_check_failed: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'),
  duration_check_failed: rejected('MEDIA', 'VIDEO_DURATION_UNSUPPORTED'),
  video_pull_failed: rejected('MEDIA', 'MEDIA_DOWNLOAD_FAILED'),
  spam_risk_too_many_posts: rejected('CONTENT', 'DAILY_LIMIT_REACHED'),
  spam_risk_user_banned_from_posting: rejected('CONTENT', 'SPAM_SUSPECTED'),
  spam_risk_text: rejected('CONTENT', 'SPAM_SUSPECTED'),
  spam_risk: rejected('CONTENT', 'SPAM_SUSPECTED'),
  auth_removed: () => new ProviderAuthError('TOKEN_REVOKED'),
  internal: () => new ProviderTemporaryError('SERVER_ERROR'),
};

const failure = (reason: string | undefined): Error =>
  (reason ? FAIL_REASONS[reason]?.() : undefined) ??
  new ProviderRejectedError('MEDIA', 'MEDIA_PROCESSING_FAILED');

/** Partes do upload (regras do `FILE_UPLOAD`): `total_chunk_count = floor(tamanho / parte)`. */
export function chunkPlan(size: number, chunkBytes = TIKTOK_CHUNK_BYTES) {
  const chunkSize = size < MIN_CHUNK ? size : Math.min(size, chunkBytes);
  const count = Math.max(1, Math.floor(size / chunkSize));
  const parts = Array.from({ length: count }, (_, i) => {
    const start = i * chunkSize;
    const end = i === count - 1 ? size : start + chunkSize;
    return { start, length: end - start };
  });
  return { chunkSize, count, parts };
}

export interface TikTokPublisherOptions {
  /** Espera entre consultas ao status; dobra a cada consulta até `maxPollMs`. */
  pollMs?: number;
  maxPollMs?: number;
  /** Depois disso, quem decide é a verificação (Regra 7b). */
  waitTimeoutMs?: number;
  chunkBytes?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export class TikTokPublisher implements SocialPublisher {
  readonly platform = 'TIKTOK' as const;
  private readonly pollMs: number;
  private readonly maxPollMs: number;
  private readonly waitTimeoutMs: number;
  private readonly chunkBytes: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(options: TikTokPublisherOptions = {}) {
    this.pollMs = options.pollMs ?? 3_000;
    this.maxPollMs = options.maxPollMs ?? 30_000;
    this.waitTimeoutMs = options.waitTimeoutMs ?? 4 * 60_000;
    this.chunkBytes = Math.min(Math.max(options.chunkBytes ?? TIKTOK_CHUNK_BYTES, MIN_CHUNK), MAX_CHUNK);
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
  }

  /** Regra 6.3: as privacidades e a duração máxima vêm da conta, na hora. */
  async liveIssues(credentials: PublishCredentials, target: PublishTarget): Promise<PostIssue[]> {
    const info = await this.creatorInfo(credentials.accessToken);
    return validateTarget({
      platform: 'TIKTOK',
      format: target.format,
      caption: target.caption,
      media: target.media,
      options: target.options,
      account: {
        privacyOptions: info.privacy_level_options,
        ...(info.max_video_post_duration_sec
          ? { maxVideoDurationSec: info.max_video_post_duration_sec }
          : {}),
      },
    });
  }

  async publish(context: PublishContext): Promise<PublishResult> {
    const { credentials, target } = context;
    const token = credentials.accessToken;
    const [video] = target.media;
    if (target.format !== 'VIDEO' || !video || target.media.length !== 1) {
      throw new ProviderRejectedError('CONTENT', 'VALIDATION_FAILED');
    }

    // O TikTok pede o `creator_info` antes de cada publicação: a conta pode ter mudado.
    const info = await this.creatorInfo(token);
    const options = target.options;
    const privacy = typeof options.privacy === 'string' ? options.privacy : '';
    if (!info.privacy_level_options.includes(privacy)) {
      throw new ProviderRejectedError('CONTENT', 'PRIVACY_NOT_ALLOWED');
    }
    const maxSec = info.max_video_post_duration_sec;
    if (maxSec && video.durationMs !== null && video.durationMs > maxSec * 1000) {
      throw new ProviderRejectedError('MEDIA', 'VIDEO_DURATION_UNSUPPORTED');
    }

    const plan = chunkPlan(video.sizeBytes, this.chunkBytes);
    const init = parse(
      initSchema,
      await this.call(token, 'tt_publish_init', INIT_URL, {
        post_info: {
          title: target.caption,
          privacy_level: privacy,
          disable_comment: options.allowComments === false || info.comment_disabled === true,
          disable_duet: options.allowDuet !== true || info.duet_disabled === true,
          disable_stitch: options.allowStitch !== true || info.stitch_disabled === true,
          brand_content_toggle: options.brandContent === true,
          brand_organic_toggle: options.brandOrganic === true,
        },
        source_info: {
          source: 'FILE_UPLOAD',
          video_size: video.sizeBytes,
          chunk_size: plan.chunkSize,
          total_chunk_count: plan.count,
        },
      }),
    ).data;
    const state: TikTokState = {
      publishId: init.publish_id,
      ...(info.creator_username ? { username: info.creator_username } : {}),
    };
    await context.saveState(state);

    for (const [i, part] of plan.parts.entries()) {
      if (i === plan.count - 1) await context.markSendStarted();
      await this.uploadPart(init.upload_url, video, part, video.sizeBytes);
    }

    const done = await this.waitComplete(token, init.publish_id);
    return this.result(state, done);
  }

  /** Regra 7b: o status do `publish_id` diz se saiu, se falhou ou se ainda processa. */
  async verify({ credentials, state }: VerifyContext): Promise<VerifyResult> {
    const saved = state as TikTokState | null;
    // Sem `publish_id` não houve upload: nada sai.
    if (!saved?.publishId) return { status: 'NOT_PUBLISHED' };
    const status = await this.status(credentials.accessToken, saved.publishId);
    if (status.status === 'PUBLISH_COMPLETE')
      return { status: 'PUBLISHED', result: this.result(saved, status) };
    if (status.status === 'FAILED') return { status: 'NOT_PUBLISHED' };
    return { status: 'IN_PROGRESS' };
  }

  /**
   * Vídeo privado (`SELF_ONLY`) não ganha id público: o `publish_id` fica de id externo e não há
   * link (AGE-07.5, "quando a rede informar").
   */
  private result(state: TikTokState, status: PublishStatus): PublishResult {
    const postId = status.publicaly_available_post_id?.[0];
    if (postId === undefined) return { externalId: state.publishId!, permalink: null };
    const id = String(postId);
    return {
      externalId: id,
      permalink: state.username ? `https://www.tiktok.com/@${state.username}/video/${id}` : null,
    };
  }

  private async uploadPart(
    url: string,
    video: PublishMedia,
    part: { start: number; length: number },
    total: number,
  ): Promise<void> {
    const bytes = await video.readRange(part.start, part.length);
    if (bytes.byteLength !== part.length) throw new ProviderTemporaryError('BAD_RESPONSE');
    const response = await socialRequest({
      provider: 'TIKTOK',
      operation: 'tt_publish_upload',
      url,
      method: 'PUT',
      headers: {
        'Content-Type': video.mime,
        'Content-Range': `bytes ${part.start}-${part.start + part.length - 1}/${total}`,
      },
      bytes,
      ignoreBody: true,
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });
    // 206 nas partes do meio, 201 na última. Recusa de uma parte: o upload recomeça do zero.
    if (!response.ok) throw new ProviderTemporaryError('BAD_RESPONSE');
  }

  /**
   * Espera `PUBLISH_COMPLETE`, já depois do ponto sem volta. `FAILED` → o motivo decide; demora →
   * temporário (vira verificação). Erro da própria consulta (acesso, recusa, rede) não diz nada do
   * vídeo: vira incerto, e só a verificação decide (AGE-10.2), nunca retenção nem recusa.
   */
  private async waitComplete(token: string, publishId: string): Promise<PublishStatus> {
    const deadline = this.now() + this.waitTimeoutMs;
    let wait = this.pollMs;
    for (;;) {
      let status: PublishStatus;
      try {
        status = await this.status(token, publishId);
      } catch (error) {
        if (error instanceof ProviderTemporaryError) throw error;
        throw new PublishUncertainError('status_fetch');
      }
      if (status.status === 'PUBLISH_COMPLETE') return status;
      if (status.status === 'FAILED') throw failure(status.fail_reason);
      if (this.now() + wait > deadline) throw new ProviderTemporaryError('TIMEOUT');
      await this.sleep(wait);
      wait = Math.min(wait * 2, this.maxPollMs);
    }
  }

  private async creatorInfo(token: string): Promise<CreatorInfo> {
    return parse(creatorInfoSchema, await this.call(token, 'tt_creator_info', CREATOR_INFO_URL, {})).data;
  }

  private async status(token: string, publishId: string): Promise<PublishStatus> {
    return parse(
      statusSchema,
      await this.call(token, 'tt_publish_status', STATUS_URL, { publish_id: publishId }),
    ).data;
  }

  private async call(token: string, operation: string, url: string, json: unknown): Promise<unknown> {
    const response = await socialRequest({
      provider: 'TIKTOK',
      operation,
      url,
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      json,
      isRateLimit,
      keepLargeIntegers: true,
    });
    const code = envelope.safeParse(response.body).data?.error?.code;
    if (!response.ok || (code && code !== 'ok')) throw apiError(response.status, code);
    return response.body;
  }
}
