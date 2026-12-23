/**
 * Publicação no Instagram pela Graph API (AGE-07.1), igual nos dois caminhos de login do CON-02: o
 * Login do Facebook usa o token da Página e o Unified Login o do usuário de sistema, ambos em
 * `graph.facebook.com` com `appsecret_proof` (ADR-019). Fluxo: containers (a Meta baixa a mídia do
 * nosso storage por link assinado, AGE-07.6) → espera `FINISHED` → `media_publish` (ponto sem volta)
 * → id e link. Containers não podem ser apagados: os não usados vencem em 24 h (sem `discardPrepared`).
 */
import { collaboratorsOf, type PostFailureMessageKey, z } from '@crmsociais/shared';
import { MetaGraph, type MetaAppConfig, type MetaError, type MetaErrorMap, parse } from '../meta-graph';
import { ProviderAuthError, ProviderTemporaryError } from '../social-provider';
import {
  COMMENT_VERIFY_LIMIT,
  commentErrorMap,
  findOwnComment,
  parseMetaTime as parseCommentTime,
} from './meta-comment';
import {
  type CommentContext,
  type CommentVerifyContext,
  type CommentVerifyResult,
  type PublishContext,
  type PublishCredentials,
  type PublishMedia,
  type PublishResult,
  type PublishState,
  type PublishTarget,
  ProviderRejectedError,
  PublishUncertainError,
  type SocialPublisher,
  type VerifyContext,
  type VerifyResult,
} from './social-publisher';

/** Estado guardado (cifrado) em `publish_state_enc`. */
export interface InstagramState extends PublishState {
  /** Container que vai para o `media_publish` (o pai, no carrossel). */
  containerId: string;
  childIds?: string[];
  /** Quando o container foi criado (ms): ele vence em 24 h. */
  createdAt: number;
  /** Id da mídia, gravado logo depois do `media_publish`. */
  mediaId?: string;
}

export interface InstagramPublisherOptions {
  /** Espera entre consultas ao status do container; dobra a cada consulta até `maxPollMs`. */
  pollMs?: number;
  maxPollMs?: number;
  /** Desiste de esperar o processamento (erro temporário: a próxima tentativa reaproveita o container). */
  waitTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Containers vencem em 24 h: com folga, não publica um prestes a vencer. */
const CONTAINER_REUSE_MS = 23 * 3_600_000;
/** A lista de mídias da verificação: as últimas 25 (Regra 7b). */
const VERIFY_MEDIA_LIMIT = '25';
const VERIFY_SLACK_MS = 60_000;
/**
 * O `media_publish` costuma levar mais de 10 s (visto em produção, 21/12/2026): com o prazo padrão,
 * o pedido caía em `TIMEOUT` enquanto a Meta terminava de publicar.
 */
const MEDIA_PUBLISH_TIMEOUT_MS = 60_000;

const idSchema = z.object({ id: z.string().min(1) });
const statusSchema = z.object({
  status_code: z.enum(['EXPIRED', 'ERROR', 'FINISHED', 'IN_PROGRESS', 'PUBLISHED']),
});
type ContainerStatus = z.output<typeof statusSchema>['status_code'];
const permalinkSchema = z.object({ id: z.string(), permalink: z.string().optional() });
const mediaListSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      caption: z.string().optional(),
      timestamp: z.string().optional(),
      permalink: z.string().optional(),
    }),
  ),
});
const commentsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      text: z.string().optional(),
      timestamp: z.string().optional(),
      from: z.object({ id: z.string() }).optional(),
    }),
  ),
});
const limitSchema = z.object({
  data: z.array(
    z.object({
      quota_usage: z.number(),
      config: z.object({ quota_total: z.number() }).optional(),
    }),
  ),
});

const rejected = (kind: 'CONTENT' | 'MEDIA', key: PostFailureMessageKey) => () =>
  new ProviderRejectedError(kind, key);
const temporary = (kind: 'SERVER_ERROR' | 'RATE_LIMITED') => () => new ProviderTemporaryError(kind);

/**
 * Subcódigos da publicação (códigos de erro da Content Publishing API). Conferir na conferência em
 * sandbox; o que não estiver aqui segue a regra geral da Meta (`meta-graph.ts`).
 */
const SUBCODES: Record<number, () => Error> = {
  2207001: temporary('SERVER_ERROR'), // erro interno do Instagram
  2207003: temporary('SERVER_ERROR'), // tempo esgotado ao baixar a mídia
  2207004: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'), // imagem grande demais
  2207005: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'), // formato de imagem
  2207008: temporary('SERVER_ERROR'), // container venceu: a próxima tentativa cria outro
  2207009: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'), // proporção
  2207010: rejected('CONTENT', 'CAPTION_REJECTED'), // legenda longa demais
  2207020: temporary('SERVER_ERROR'), // mídia vencida: cria de novo
  2207023: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'), // tipo de mídia desconhecido
  2207026: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'), // formato de vídeo
  2207027: temporary('SERVER_ERROR'), // mídia ainda não pronta
  2207028: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'), // carrossel inválido
  2207032: temporary('SERVER_ERROR'), // falha ao criar a mídia
  2207042: temporary('RATE_LIMITED'), // limite de publicações em 24 h
  2207050: () => new ProviderAuthError('ACCOUNT_UNAVAILABLE'), // conta inativa ou restrita
  2207051: rejected('CONTENT', 'SPAM_SUSPECTED'), // ação bloqueada (spam)
  2207052: rejected('MEDIA', 'MEDIA_DOWNLOAD_FAILED'), // não conseguiu baixar a mídia
  2207053: temporary('SERVER_ERROR'), // falha desconhecida no upload
  2207057: rejected('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED'), // capa do vídeo fora da duração
};

/** Códigos de recusa da mídia sem subcódigo próprio. */
const MEDIA_CODES = new Set([352, 36000, 36001, 36003, 36004]);

/** Subcódigo relatado para colaborador recusado ("User not visible", não documentado; COL-02.2). */
export const COLLABORATOR_REJECTED_SUBCODE = 2207066;

const citesCollaborators = (error: MetaError) =>
  [error.message, error.error_user_title, error.error_user_msg].some((text) =>
    text?.toLowerCase().includes('collaborator'),
  );

/**
 * COL-02.2: a Meta recusou um colaborador (código 210/2207066; 110 "Invalid user id", visto no
 * primeiro teste real como 110/2207018; ou erro de parâmetro `#100` que cita `collaborators`). Só
 * vale quando o destino tem colaboradores: falha definitiva, sem nova tentativa.
 */
export function collaboratorErrorMap(error: MetaError): Error | undefined {
  const rejected =
    (error.code === 210 && error.error_subcode === COLLABORATOR_REJECTED_SUBCODE) ||
    error.code === 110 ||
    (error.code === 100 && citesCollaborators(error));
  return rejected ? new ProviderRejectedError('CONTENT', 'COLLABORATOR_REJECTED') : undefined;
}

export function instagramErrorMap(error: MetaError): Error | undefined {
  const bySubcode = error.error_subcode !== undefined ? SUBCODES[error.error_subcode] : undefined;
  if (bySubcode) return bySubcode();
  if (MEDIA_CODES.has(error.code)) return new ProviderRejectedError('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED');
  return undefined;
}

/** Com colaboradores, a recusa deles é definitiva (COL-02.2); sem, só o mapa da rede. */
function errorMapFor(target: PublishTarget): MetaErrorMap {
  return collaboratorsOf(target.options).length > 0
    ? (error) => collaboratorErrorMap(error) ?? instagramErrorMap(error)
    : instagramErrorMap;
}

export class InstagramPublisher implements SocialPublisher {
  readonly platform = 'INSTAGRAM' as const;
  private readonly graph: MetaGraph;
  private readonly pollMs: number;
  private readonly maxPollMs: number;
  private readonly waitTimeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(config: MetaAppConfig, options: InstagramPublisherOptions = {}) {
    // O rótulo do provedor só aparece no log das chamadas.
    this.graph = new MetaGraph('META_FACEBOOK', config);
    this.pollMs = options.pollMs ?? 2_000;
    this.maxPollMs = options.maxPollMs ?? 30_000;
    this.waitTimeoutMs = options.waitTimeoutMs ?? 5 * 60_000;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
  }

  /**
   * Regra 6.4 e Regra 12: confere a cota de 24 h (`content_publishing_limit`) e cria os containers
   * esperando `FINISHED`. Cota esgotada é temporária: a publicação tenta de novo mais tarde.
   */
  async prepare({ credentials, target }: PublishContext): Promise<InstagramState> {
    await this.assertQuota(credentials);
    const state = await this.createContainers(credentials, target);
    await this.waitFinished(credentials, state.containerId);
    return state;
  }

  async publish(context: PublishContext): Promise<PublishResult> {
    const { credentials, target } = context;
    const reused = await this.reusable(context);
    if (reused && 'published' in reused) return reused.published;
    let state = reused?.state ?? null;
    if (!state) {
      state = await this.createContainers(credentials, target);
      // A próxima tentativa (ou a verificação) acha o container mesmo se o processo cair aqui.
      await context.saveState(state);
      await this.waitFinished(credentials, state.containerId);
    }

    await context.markSendStarted();
    const published = parse(
      idSchema,
      await this.graph.postAs(
        credentials.accessToken,
        'ig_media_publish',
        `${credentials.externalId}/media_publish`,
        { creation_id: state.containerId },
        // COL-02.2: a recusa do colaborador também pode vir só no `media_publish`.
        errorMapFor(target),
        'graph',
        MEDIA_PUBLISH_TIMEOUT_MS,
      ),
    );
    await context.saveState({ ...state, mediaId: published.id });
    return { externalId: published.id, permalink: await this.permalink(credentials, published.id) };
  }

  /** Regra 7b: pelo estado do container e, se publicado, pela lista de mídias. */
  async verify({ credentials, target, state, sendStartedAt }: VerifyContext): Promise<VerifyResult> {
    const saved = state as InstagramState | null;
    if (saved?.mediaId) {
      return {
        status: 'PUBLISHED',
        result: { externalId: saved.mediaId, permalink: await this.permalink(credentials, saved.mediaId) },
      };
    }
    if (!saved?.containerId) return { status: 'NOT_PUBLISHED' };

    const status = await this.containerStatus(credentials, saved.containerId);
    if (status !== 'PUBLISHED') return { status: 'NOT_PUBLISHED' };
    const found = await this.findPublished(credentials, target, sendStartedAt);
    return found ? { status: 'PUBLISHED', result: found } : { status: 'UNKNOWN' };
  }

  /**
   * Primeiro comentário (CMP-11.3): `POST /{ig-media-id}/comments`. O Instagram não devolve link
   * do comentário (CMP-11.6: "quando a rede devolver").
   */
  async publishComment({ credentials, comment, markSendStarted }: CommentContext): Promise<PublishResult> {
    await markSendStarted();
    const created = parse(
      idSchema,
      await this.graph.postAs(
        credentials.accessToken,
        'ig_create_comment',
        `${comment.postExternalId}/comments`,
        { message: comment.text },
        commentErrorMap,
      ),
    );
    return { externalId: created.id, permalink: null };
  }

  /** Regra 4.5: o comentário da própria conta, com o texto exato, feito depois do envio. */
  async verifyComment({
    credentials,
    comment,
    sendStartedAt,
  }: CommentVerifyContext): Promise<CommentVerifyResult> {
    const { data } = parse(
      commentsSchema,
      await this.graph.getAs(
        credentials.accessToken,
        'ig_list_comments',
        `${comment.postExternalId}/comments`,
        { fields: 'id,text,timestamp,from', limit: COMMENT_VERIFY_LIMIT },
        commentErrorMap,
      ),
    );
    return findOwnComment(
      data.map((c) => ({
        id: c.id,
        text: c.text ?? '',
        authorId: c.from?.id,
        at: parseCommentTime(c.timestamp),
        permalink: null,
      })),
      credentials.externalId,
      comment.text,
      sendStartedAt,
    );
  }

  private async assertQuota(credentials: PublishCredentials): Promise<void> {
    const { data } = parse(
      limitSchema,
      await this.graph.getAs(
        credentials.accessToken,
        'ig_publishing_limit',
        `${credentials.externalId}/content_publishing_limit`,
        { fields: 'quota_usage,config' },
        instagramErrorMap,
      ),
    );
    const usage = data[0];
    if (usage?.config && usage.quota_usage >= usage.config.quota_total) {
      throw new ProviderTemporaryError('RATE_LIMITED');
    }
  }

  /**
   * Container guardado ainda utilizável; `null` → criar outro. Container já `PUBLISHED` (um
   * `media_publish` anterior que caiu em `TIMEOUT` e a Meta concluiu depois): devolve a mídia achada
   * e nunca cria outro container, que publicaria o post duas vezes (AGE-10.2).
   */
  private async reusable({
    credentials,
    target,
    state,
    markSendStarted,
  }: PublishContext): Promise<{ state: InstagramState } | { published: PublishResult } | null> {
    const saved = state as InstagramState | null;
    if (!saved?.containerId || typeof saved.createdAt !== 'number') return null;
    if (this.now() - saved.createdAt > CONTAINER_REUSE_MS) return null;
    const status = await this.containerStatus(credentials, saved.containerId);
    if (status === 'PUBLISHED') {
      const found = await this.findPublished(credentials, target, new Date(saved.createdAt));
      if (!found) {
        // Publicado sem a mídia na lista: só a verificação decide, e nunca às cegas outra vez.
        await markSendStarted();
        throw new PublishUncertainError('container_published');
      }
      return { published: found };
    }
    if (status === 'FINISHED') return { state: saved };
    if (status === 'IN_PROGRESS') {
      await this.waitFinished(credentials, saved.containerId);
      return { state: saved };
    }
    return null;
  }

  private async createContainers(
    credentials: PublishCredentials,
    target: PublishTarget,
  ): Promise<InstagramState> {
    const createdAt = this.now();
    // COL-02.1: colaboradores só no container que vai para o `media_publish` (no carrossel, o pai).
    const collaborators = collaboratorsOf(target.options);
    const collab: Record<string, string> =
      collaborators.length > 0 ? { collaborators: JSON.stringify(collaborators) } : {};
    const map = errorMapFor(target);
    if (target.format === 'CAROUSEL') {
      const childIds: string[] = [];
      for (const item of target.media) {
        childIds.push(
          await this.create(credentials, { ...(await mediaParams(item)), is_carousel_item: 'true' }),
        );
      }
      // Os filhos processam antes do pai ser aceito.
      for (const child of childIds) await this.waitFinished(credentials, child);
      const containerId = await this.create(
        credentials,
        { media_type: 'CAROUSEL', children: childIds.join(','), caption: target.caption, ...collab },
        map,
      );
      return { containerId, childIds, createdAt };
    }

    const [item] = target.media;
    if (!item) throw new ProviderRejectedError('MEDIA', 'MEDIA_FORMAT_UNSUPPORTED');
    const params: Record<string, string> =
      target.format === 'REEL'
        ? { media_type: 'REELS', video_url: await item.signedUrl() }
        : { image_url: await item.signedUrl() };
    const containerId = await this.create(
      credentials,
      { ...params, caption: target.caption, ...collab },
      map,
    );
    return { containerId, createdAt };
  }

  private async create(
    credentials: PublishCredentials,
    form: Record<string, string>,
    map: MetaErrorMap = instagramErrorMap,
  ): Promise<string> {
    const body = await this.graph.postAs(
      credentials.accessToken,
      'ig_create_container',
      `${credentials.externalId}/media`,
      form,
      map,
    );
    return parse(idSchema, body).id;
  }

  private async containerStatus(
    credentials: PublishCredentials,
    containerId: string,
  ): Promise<ContainerStatus> {
    const body = await this.graph.getAs(
      credentials.accessToken,
      'ig_container_status',
      containerId,
      { fields: 'status_code' },
      instagramErrorMap,
    );
    return parse(statusSchema, body).status_code;
  }

  /** Espera `FINISHED`. `ERROR` → a mídia foi recusada; `EXPIRED` ou demora → temporário. */
  private async waitFinished(credentials: PublishCredentials, containerId: string): Promise<void> {
    const deadline = this.now() + this.waitTimeoutMs;
    let wait = this.pollMs;
    for (;;) {
      const status = await this.containerStatus(credentials, containerId);
      if (status === 'FINISHED') return;
      if (status === 'ERROR') throw new ProviderRejectedError('MEDIA', 'MEDIA_PROCESSING_FAILED');
      // Container já usado ou vencido: não serve para publicar.
      if (status !== 'IN_PROGRESS') throw new ProviderTemporaryError('BAD_RESPONSE');
      if (this.now() + wait > deadline) throw new ProviderTemporaryError('TIMEOUT');
      await this.sleep(wait);
      wait = Math.min(wait * 2, this.maxPollMs);
    }
  }

  /** O link é um extra: sem ele o post continua publicado (AGE-07.5, "quando a rede informar"). */
  private async permalink(credentials: PublishCredentials, mediaId: string): Promise<string | null> {
    try {
      const body = await this.graph.getAs(credentials.accessToken, 'ig_media_permalink', mediaId, {
        fields: 'permalink',
      });
      return parse(permalinkSchema, body).permalink ?? null;
    } catch (error) {
      if (error instanceof ProviderAuthError) throw error;
      return null;
    }
  }

  private async findPublished(
    credentials: PublishCredentials,
    target: PublishTarget,
    sendStartedAt: Date,
  ): Promise<PublishResult | null> {
    const { data } = parse(
      mediaListSchema,
      await this.graph.getAs(credentials.accessToken, 'ig_list_media', `${credentials.externalId}/media`, {
        fields: 'id,caption,timestamp,permalink',
        limit: VERIFY_MEDIA_LIMIT,
      }),
    );
    const since = sendStartedAt.getTime() - VERIFY_SLACK_MS;
    const match = data.find((media) => {
      const at = media.timestamp ? parseMetaTime(media.timestamp) : Number.NaN;
      return (media.caption ?? '') === target.caption && Number.isFinite(at) && at >= since;
    });
    return match ? { externalId: match.id, permalink: match.permalink ?? null } : null;
  }
}

/** A Meta manda o fuso sem dois-pontos (`+0000`). */
const parseMetaTime = (value: string) => Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));

/** Filho do carrossel: imagem ou vídeo, pelo link assinado do nosso storage. */
async function mediaParams(item: PublishMedia): Promise<Record<string, string>> {
  return item.kind === 'VIDEO'
    ? { media_type: 'VIDEO', video_url: await item.signedUrl() }
    : { image_url: await item.signedUrl() };
}
