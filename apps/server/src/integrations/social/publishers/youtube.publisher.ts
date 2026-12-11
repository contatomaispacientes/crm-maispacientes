/**
 * Publicação no YouTube pelo upload resumível da Data API v3 (AGE-07.4). A sessão é aberta com
 * título, descrição, privacidade final e "feito para crianças"; o vídeo sobe em partes lidas do nosso
 * storage (AGE-07.6). Sem upload antecipado: mudar a privacidade (`videos.update`) e apagar o vídeo
 * (`videos.delete`) exigem o escopo `youtube.force-ssl`, que a conexão não pede (design, Changelog de
 * 11/12/2026). O ponto sem volta é a última parte (Regra 7b): `markSendStarted` vem logo antes, com a
 * URL da sessão já gravada; a verificação consulta a sessão e uma nova tentativa a retoma.
 */
import { createHash } from 'node:crypto';
import { type PostFailureMessageKey, z } from '@crmsociais/shared';
import { socialRequest, type SocialResponse } from '../http';
import { ProviderAuthError, ProviderTemporaryError } from '../social-provider';
import {
  type PublishContext,
  type PublishMedia,
  type PublishResult,
  type PublishState,
  type PublishTarget,
  ProviderRejectedError,
  type SocialPublisher,
  type VerifyContext,
  type VerifyResult,
} from './social-publisher';

const UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos';

const KB256 = 256 * 1024;
/** Partes múltiplas de 256 KB (exigência do protocolo), iguais menos a última. */
export const YOUTUBE_CHUNK_BYTES = 32 * KB256; // 8 MB
/** Uma parte de 8 MB pode demorar mais que o timeout padrão das chamadas. */
const UPLOAD_TIMEOUT_MS = 120_000;
/** Respostas 308 seguidas sem avanço antes de desistir da tentativa. */
const MAX_STALLS = 3;

/** Estado guardado (cifrado) em `publish_state_enc`. */
export interface YouTubeState extends PublishState {
  /** Sessão do upload, gravada antes da primeira parte: é por ela que a verificação acha o vídeo. */
  uploadUrl?: string;
  /** Metadados e arquivo da sessão: depois de uma edição, a sessão antiga não é retomada. */
  fingerprint?: string;
}

const fingerprintOf = (metadata: unknown, video: PublishMedia) =>
  createHash('sha256')
    .update(JSON.stringify({ metadata, assetId: video.assetId, size: video.sizeBytes, mime: video.mime }))
    .digest('hex');

/** O token vai junto ao endereço da sessão: só hosts do Google. */
const isGoogleUploadUrl = (value: string) => {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      (url.hostname === 'googleapis.com' || url.hostname.endsWith('.googleapis.com'))
    );
  } catch {
    return false;
  }
};

const PRIVACY = { PUBLIC: 'public', UNLISTED: 'unlisted', PRIVATE: 'private' } as const;

const videoSchema = z.object({
  id: z.string().min(1),
  status: z
    .object({
      uploadStatus: z.string().optional(),
      rejectionReason: z.string().optional(),
      failureReason: z.string().optional(),
    })
    .optional(),
});
type Video = z.output<typeof videoSchema>;

const apiErrorSchema = z.object({
  error: z.object({ errors: z.array(z.object({ reason: z.string().optional() })).optional() }),
});
const reasonsOf = (body: unknown) =>
  (apiErrorSchema.safeParse(body).data?.error.errors ?? []).map((item) => item.reason ?? '');

const QUOTA_REASONS = new Set([
  'quotaExceeded',
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'dailyLimitExceeded',
]);

/** Cota do projeto esgotada é temporária (Regra 13): passa no dia seguinte. */
const isRateLimit = ({ status, body }: SocialResponse) =>
  status === 403 && reasonsOf(body).some((reason) => QUOTA_REASONS.has(reason));

const rejected = (kind: 'CONTENT' | 'MEDIA', key: PostFailureMessageKey) => () =>
  new ProviderRejectedError(kind, key);

/** `error.errors[].reason` das chamadas do upload. O que não está aqui segue a regra geral. */
const REASONS: Record<string, () => Error> = {
  insufficientPermissions: () => new ProviderAuthError('PERMISSION_REMOVED'),
  forbidden: () => new ProviderAuthError('AUTH_ERROR'),
  youtubeSignupRequired: () => new ProviderAuthError('ACCOUNT_UNAVAILABLE'),
  // O canal passou do número de vídeos que pode enviar por dia.
  uploadLimitExceeded: rejected('CONTENT', 'DAILY_LIMIT_REACHED'),
  invalidTitle: rejected('CONTENT', 'VALIDATION_FAILED'),
  invalidDescription: rejected('CONTENT', 'CAPTION_REJECTED'),
  invalidTags: rejected('CONTENT', 'CAPTION_REJECTED'),
  invalidVideoMetadata: rejected('CONTENT', 'VALIDATION_FAILED'),
  invalidCategoryId: rejected('CONTENT', 'VALIDATION_FAILED'),
  mediaBodyRequired: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'),
  invalidFilename: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'),
};

/**
 * 401 é temporário, como na verificação da spec 01: pode ser só o acesso vencido antes da hora, e a
 * renovação seguinte decide o motivo pelo `invalid_grant`.
 */
function apiError({ status, body }: SocialResponse): Error {
  for (const reason of reasonsOf(body)) {
    const mapped = REASONS[reason];
    if (mapped) return mapped();
  }
  if (status === 400) return new ProviderRejectedError('CONTENT', 'VALIDATION_FAILED');
  return new ProviderTemporaryError('BAD_RESPONSE');
}

/** Vídeo recusado ou com falha já na resposta do upload (`status.uploadStatus`). */
const REJECTIONS: Record<string, () => Error> = {
  duplicate: rejected('CONTENT', 'DUPLICATE_CONTENT'),
  length: rejected('MEDIA', 'VIDEO_DURATION_UNSUPPORTED'),
  copyright: rejected('CONTENT', 'CONTENT_REJECTED'),
  inappropriate: rejected('CONTENT', 'CONTENT_REJECTED'),
  legal: rejected('CONTENT', 'CONTENT_REJECTED'),
  termsOfUse: rejected('CONTENT', 'CONTENT_REJECTED'),
  trademark: rejected('CONTENT', 'CONTENT_REJECTED'),
  uploaderAccountClosed: () => new ProviderAuthError('ACCOUNT_UNAVAILABLE'),
  uploaderAccountSuspended: () => new ProviderAuthError('ACCOUNT_UNAVAILABLE'),
};
const FAILURES: Record<string, () => Error> = {
  codec: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'),
  invalidFile: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'),
  emptyFile: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'),
  tooSmall: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'),
  conversion: rejected('MEDIA', 'MEDIA_PROCESSING_FAILED'),
};

function checkUploaded(video: Video): void {
  const status = video.status;
  if (status?.uploadStatus === 'rejected') {
    throw (
      (status.rejectionReason ? REJECTIONS[status.rejectionReason]?.() : undefined) ??
      new ProviderRejectedError('CONTENT', 'CONTENT_REJECTED')
    );
  }
  if (status?.uploadStatus === 'failed') {
    throw (
      (status.failureReason ? FAILURES[status.failureReason]?.() : undefined) ??
      new ProviderRejectedError('MEDIA', 'MEDIA_PROCESSING_FAILED')
    );
  }
}

/** Próximo byte a enviar pelo `Range` de um 308 (`bytes=0-N`); sem `Range`, nada chegou. */
function nextOffset(response: SocialResponse): number {
  const range = response.headers?.get('range');
  if (!range) return 0;
  const match = /^bytes=0-(\d+)$/.exec(range.trim());
  if (!match) throw new ProviderTemporaryError('BAD_RESPONSE');
  return Number(match[1]) + 1;
}

type SessionStatus =
  { kind: 'COMPLETE'; video: Video } | { kind: 'INCOMPLETE'; next: number } | { kind: 'EXPIRED' };

export interface YouTubePublisherOptions {
  chunkBytes?: number;
}

export class YouTubePublisher implements SocialPublisher {
  readonly platform = 'YOUTUBE' as const;
  private readonly chunkBytes: number;

  constructor(options: YouTubePublisherOptions = {}) {
    const wanted = options.chunkBytes ?? YOUTUBE_CHUNK_BYTES;
    this.chunkBytes = Math.max(KB256, Math.floor(wanted / KB256) * KB256);
  }

  async publish(context: PublishContext): Promise<PublishResult> {
    const { credentials, target } = context;
    const token = credentials.accessToken;
    const [video] = target.media;
    if (target.format !== 'VIDEO' || !video || target.media.length !== 1 || video.kind !== 'VIDEO') {
      throw new ProviderRejectedError('CONTENT', 'VALIDATION_FAILED');
    }
    const metadata = this.metadata(target);
    const fingerprint = fingerprintOf(metadata, video);

    // Uma tentativa anterior deixou a sessão: retoma, sem duplicar o vídeo (Regra 7b). Sessão aberta
    // com outros metadados ou outro arquivo (o post foi editado) só vale se já terminou: o vídeo saiu.
    let offset = 0;
    const saved = context.state as YouTubeState | null;
    let uploadUrl = saved?.uploadUrl;
    if (uploadUrl) {
      const status = await this.sessionStatus(token, uploadUrl, video.sizeBytes);
      if (status.kind === 'COMPLETE') {
        checkUploaded(status.video);
        return this.result(status.video);
      }
      if (status.kind === 'INCOMPLETE' && saved?.fingerprint === fingerprint) offset = status.next;
      else uploadUrl = undefined;
    }

    let sendMarked = false;
    let reopened = false;
    let stalls = 0;
    for (;;) {
      if (!uploadUrl) {
        uploadUrl = await this.openSession(token, video, metadata);
        await context.saveState({ uploadUrl, fingerprint } satisfies YouTubeState);
        offset = 0;
      }
      // Tudo já chegou (o 308 disse o último byte): a consulta da sessão devolve o vídeo.
      if (offset >= video.sizeBytes) {
        const status = await this.sessionStatus(token, uploadUrl, video.sizeBytes);
        if (status.kind !== 'COMPLETE') throw new ProviderTemporaryError('BAD_RESPONSE');
        checkUploaded(status.video);
        return this.result(status.video);
      }
      const length = Math.min(this.chunkBytes, video.sizeBytes - offset);
      if (offset + length === video.sizeBytes && !sendMarked) {
        await context.markSendStarted();
        sendMarked = true;
      }
      const response = await this.uploadPart(token, uploadUrl, video, offset, length);
      if (response.ok) {
        const uploaded = this.parseVideo(response.body);
        checkUploaded(uploaded);
        return this.result(uploaded);
      }
      if (response.status === 404 && !reopened) {
        // Sessão vencida: nenhum vídeo foi criado nela, então é seguro abrir outra e recomeçar.
        reopened = true;
        uploadUrl = undefined;
        continue;
      }
      if (response.status !== 308) {
        if (response.status === 404) throw new ProviderTemporaryError('BAD_RESPONSE');
        throw apiError(response);
      }
      const next = nextOffset(response);
      stalls = next > offset ? 0 : stalls + 1;
      if (stalls >= MAX_STALLS || next > video.sizeBytes) throw new ProviderTemporaryError('BAD_RESPONSE');
      offset = next;
    }
  }

  /**
   * Regra 7b: a sessão diz se o upload terminou (id do vídeo), se falta algo (a nova tentativa
   * retoma) ou se venceu sem resposta (não há como saber se o vídeo saiu).
   */
  async verify({ credentials, target, state }: VerifyContext): Promise<VerifyResult> {
    const uploadUrl = (state as YouTubeState | null)?.uploadUrl;
    const [video] = target.media;
    // Sem sessão não houve upload: nada sai.
    if (!uploadUrl || !video) return { status: 'NOT_PUBLISHED' };
    const status = await this.sessionStatus(credentials.accessToken, uploadUrl, video.sizeBytes);
    if (status.kind === 'COMPLETE') {
      // Recusado na chegada: a nova tentativa acha a sessão completa e registra o motivo.
      const upload = status.video.status?.uploadStatus;
      if (upload === 'rejected' || upload === 'failed') return { status: 'NOT_PUBLISHED' };
      return { status: 'PUBLISHED', result: this.result(status.video) };
    }
    if (status.kind === 'INCOMPLETE') return { status: 'NOT_PUBLISHED' };
    return { status: 'UNKNOWN' };
  }

  private metadata(target: PublishTarget) {
    const { options } = target;
    const privacy = PRIVACY[options.privacy as keyof typeof PRIVACY];
    const title = typeof options.title === 'string' ? options.title.trim() : '';
    if (!privacy || title === '' || typeof options.madeForKids !== 'boolean') {
      throw new ProviderRejectedError('CONTENT', 'VALIDATION_FAILED');
    }
    const tags = Array.isArray(options.tags) ? options.tags.filter((tag) => typeof tag === 'string') : [];
    return {
      snippet: { title, description: target.caption, ...(tags.length > 0 ? { tags } : {}) },
      status: { privacyStatus: privacy, selfDeclaredMadeForKids: options.madeForKids },
    };
  }

  private result(video: Video): PublishResult {
    return { externalId: video.id, permalink: `https://www.youtube.com/watch?v=${video.id}` };
  }

  private parseVideo(body: unknown): Video {
    const parsed = videoSchema.safeParse(body);
    if (!parsed.success) throw new ProviderTemporaryError('BAD_RESPONSE');
    return parsed.data;
  }

  /** Abre a sessão (nada aparece no canal até a última parte) e devolve a URL dela. */
  private async openSession(
    token: string,
    video: PublishMedia,
    metadata: ReturnType<YouTubePublisher['metadata']>,
  ): Promise<string> {
    const url = new URL(UPLOAD_URL);
    url.search = new URLSearchParams({ uploadType: 'resumable', part: 'snippet,status' }).toString();
    const response = await socialRequest({
      provider: 'GOOGLE',
      operation: 'yt_upload_session',
      url,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Upload-Content-Length': String(video.sizeBytes),
        'X-Upload-Content-Type': video.mime,
      },
      json: metadata,
      isRateLimit,
    });
    if (!response.ok) throw apiError(response);
    const location = response.headers?.get('location');
    if (!location || !isGoogleUploadUrl(location)) throw new ProviderTemporaryError('BAD_RESPONSE');
    return location;
  }

  private async uploadPart(
    token: string,
    uploadUrl: string,
    video: PublishMedia,
    offset: number,
    length: number,
  ): Promise<SocialResponse> {
    const bytes = await video.readRange(offset, length);
    if (bytes.byteLength !== length) throw new ProviderTemporaryError('BAD_RESPONSE');
    return socialRequest({
      provider: 'GOOGLE',
      operation: 'yt_upload_part',
      url: uploadUrl,
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': video.mime,
        'Content-Range': `bytes ${offset}-${offset + length - 1}/${video.sizeBytes}`,
      },
      bytes,
      resumable: true,
      isRateLimit,
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });
  }

  /** `PUT` vazio com `Content-Range: bytes *\/N`: 200/201 → completo; 308 → incompleto; 404 → vencida. */
  private async sessionStatus(token: string, uploadUrl: string, size: number): Promise<SessionStatus> {
    const response = await socialRequest({
      provider: 'GOOGLE',
      operation: 'yt_upload_status',
      url: uploadUrl,
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Range': `bytes */${size}` },
      bytes: new Uint8Array(0),
      resumable: true,
      isRateLimit,
    });
    if (response.ok) return { kind: 'COMPLETE', video: this.parseVideo(response.body) };
    if (response.status === 308) return { kind: 'INCOMPLETE', next: nextOffset(response) };
    if (response.status === 404 || response.status === 410) return { kind: 'EXPIRED' };
    throw apiError(response);
  }
}
