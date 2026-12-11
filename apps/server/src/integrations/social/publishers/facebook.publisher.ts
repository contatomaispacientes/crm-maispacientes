/**
 * Publicação na Página do Facebook pela Graph API (AGE-07.2), com o token da Página e
 * `appsecret_proof`. Texto e link em `/feed`; uma foto em `/photos`; várias fotos sobem não
 * publicadas e saem juntas em `/feed` com `attached_media`; vídeo em `/videos` (host de vídeo) com
 * `file_url`. A rede baixa a mídia do nosso storage pelo link assinado (AGE-07.6).
 */
import { type PostFailureMessageKey, z } from '@crmsociais/shared';
import { MetaGraph, type MetaAppConfig, type MetaError, parse } from '../meta-graph';
import {
  type PublishContext,
  type PublishResult,
  type PublishState,
  type PublishTarget,
  ProviderRejectedError,
  type SocialPublisher,
  type VerifyContext,
  type VerifyResult,
} from './social-publisher';

/** Estado guardado (cifrado) em `publish_state_enc`. */
export interface FacebookState extends PublishState {
  /** Fotos enviadas sem publicar (várias fotos), reaproveitadas numa nova tentativa. */
  photoIds?: string[];
  /** Id do post (ou do vídeo), gravado logo depois de publicar. */
  postId?: string;
}

/** A verificação olha os posts publicados desde 1 min antes do envio (Regra 7b). */
const VERIFY_SLACK_MS = 60_000;
const VERIFY_LIMIT = '25';

const idSchema = z.object({ id: z.string().min(1), post_id: z.string().optional() });
const permalinkSchema = z.object({ permalink_url: z.string().optional() });
const postsSchema = z.object({
  data: z.array(
    z.object({ id: z.string(), message: z.string().optional(), permalink_url: z.string().optional() }),
  ),
});

const rejected = (kind: 'CONTENT' | 'MEDIA', key: PostFailureMessageKey) => () =>
  new ProviderRejectedError(kind, key);

/**
 * Recusas definitivas da publicação na Página. Conferir na conferência em sandbox; o resto segue a
 * regra geral da Meta (`meta-graph.ts`).
 */
const CODES: Record<number, () => Error> = {
  324: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'), // imagem ausente ou inválida
  352: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'), // formato de vídeo
  368: rejected('CONTENT', 'SPAM_SUSPECTED'), // considerado abusivo ou proibido
  382: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'), // vídeo pequeno demais
  389: rejected('MEDIA', 'MEDIA_DOWNLOAD_FAILED'), // não conseguiu baixar o `file_url`
  506: rejected('CONTENT', 'DUPLICATE_CONTENT'), // post igual a um recente
  6000: rejected('MEDIA', 'MEDIA_PROCESSING_FAILED'), // falha no envio do vídeo
  6001: rejected('MEDIA', 'MEDIA_PROCESSING_FAILED'),
};

export function facebookErrorMap(error: MetaError): Error | undefined {
  return CODES[error.code]?.();
}

/** A Página devolve o link relativo em vídeos (`/pagina/videos/123/`). */
const absolute = (url: string) => (url.startsWith('/') ? `https://www.facebook.com${url}` : url);

export class FacebookPublisher implements SocialPublisher {
  readonly platform = 'FACEBOOK' as const;
  private readonly graph: MetaGraph;

  constructor(config: MetaAppConfig) {
    this.graph = new MetaGraph('META_FACEBOOK', config);
  }

  async publish(context: PublishContext): Promise<PublishResult> {
    const { credentials, target } = context;
    const page = credentials.externalId;
    const token = credentials.accessToken;
    let postId: string;

    switch (target.format) {
      case 'TEXT':
      case 'LINK': {
        const form: Record<string, string> = { message: target.caption };
        const link = target.options.link;
        if (target.format === 'LINK' && typeof link === 'string') form.link = link;
        await context.markSendStarted();
        postId = await this.create(token, 'fb_feed', `${page}/feed`, form);
        break;
      }
      case 'PHOTO': {
        if (target.media.length === 1) {
          const [photo] = target.media;
          await context.markSendStarted();
          postId = await this.create(token, 'fb_photo', `${page}/photos`, {
            url: await photo!.signedUrl(),
            ...(target.caption ? { caption: target.caption } : {}),
          });
          break;
        }
        const saved = (context.state as FacebookState | null)?.photoIds;
        const photoIds =
          saved?.length === target.media.length ? saved : await this.uploadUnpublished(token, page, target);
        if (photoIds !== saved) await context.saveState({ photoIds });
        const form: Record<string, string> = { message: target.caption };
        photoIds.forEach((id, i) => {
          form[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id });
        });
        await context.markSendStarted();
        postId = await this.create(token, 'fb_feed', `${page}/feed`, form);
        break;
      }
      case 'VIDEO': {
        const [video] = target.media;
        await context.markSendStarted();
        const body = await this.graph.postAs(
          token,
          'fb_video',
          `${page}/videos`,
          { file_url: await video!.signedUrl(), description: target.caption },
          facebookErrorMap,
          'video',
        );
        postId = parse(idSchema, body).id;
        break;
      }
      default:
        throw new ProviderRejectedError('CONTENT', 'VALIDATION_FAILED');
    }

    await context.saveState({ postId });
    return { externalId: postId, permalink: await this.permalink(token, postId) };
  }

  /**
   * Regra 7b: procura nos posts publicados desde o envio um com a mensagem exata. Não achou →
   * `UNKNOWN`: a Página não dá como provar que o post não saiu (AGE-10.3).
   */
  async verify({ credentials, target, state, sendStartedAt }: VerifyContext): Promise<VerifyResult> {
    const token = credentials.accessToken;
    const saved = state as FacebookState | null;
    if (saved?.postId) {
      return {
        status: 'PUBLISHED',
        result: { externalId: saved.postId, permalink: await this.permalink(token, saved.postId) },
      };
    }
    const since = Math.floor((sendStartedAt.getTime() - VERIFY_SLACK_MS) / 1000);
    const { data } = parse(
      postsSchema,
      await this.graph.getAs(token, 'fb_published_posts', `${credentials.externalId}/published_posts`, {
        fields: 'id,message,permalink_url',
        since: String(since),
        limit: VERIFY_LIMIT,
      }),
    );
    const match = data.find((post) => (post.message ?? '') === target.caption);
    if (!match) return { status: 'UNKNOWN' };
    return {
      status: 'PUBLISHED',
      result: {
        externalId: match.id,
        permalink: match.permalink_url ? absolute(match.permalink_url) : fallbackLink(match.id),
      },
    };
  }

  private async uploadUnpublished(token: string, page: string, target: PublishTarget): Promise<string[]> {
    const ids: string[] = [];
    // Fotos não publicadas não aparecem na Página: ainda não é o ponto sem volta.
    for (const photo of target.media) {
      ids.push(
        await this.create(token, 'fb_photo_unpublished', `${page}/photos`, {
          url: await photo.signedUrl(),
          published: 'false',
        }),
      );
    }
    return ids;
  }

  private async create(token: string, operation: string, path: string, form: Record<string, string>) {
    const body = parse(idSchema, await this.graph.postAs(token, operation, path, form, facebookErrorMap));
    return body.post_id ?? body.id;
  }

  /**
   * O link é um extra (AGE-07.5); sem o campo, o endereço do post da Página. O post já existe:
   * nenhum erro aqui, nem de acesso, pode fazer a publicação parecer não feita (repetir duplicaria).
   */
  private async permalink(token: string, postId: string): Promise<string> {
    try {
      const body = await this.graph.getAs(token, 'fb_permalink', postId, { fields: 'permalink_url' });
      const url = parse(permalinkSchema, body).permalink_url;
      return url ? absolute(url) : fallbackLink(postId);
    } catch {
      return fallbackLink(postId);
    }
  }
}

/** "O link de um post da Página é https://www.facebook.com/{page_post_id}" (documentação da Meta). */
const fallbackLink = (postId: string) => `https://www.facebook.com/${postId}`;
