import type {
  PostCommentMessageKey,
  PostFailureMessageKey,
  PostFormat,
  PostIssue,
  SocialPlatform,
} from '@crmsociais/shared';
import type { Readable } from 'node:stream';

/**
 * Contrato dos publishers (spec 02, Regras 6, 7 e 7b). Cada rede implementa um; o processamento
 * (`modules/posts/publish.service.ts`) decide o destino a partir do resultado e dos erros abaixo.
 * Erros de acesso e temporários são os de `social-provider.ts` (`ProviderAuthError`,
 * `ProviderTemporaryError`): a mesma classificação da spec 01.
 */

/** Credenciais lidas no momento do uso (`GrantTokensService`, AGE-NF6). Nunca vão a log nem payload. */
export interface PublishCredentials {
  accountId: string;
  /** Id da conta na rede (Página, conta profissional, canal, open_id). */
  externalId: string;
  accessToken: string;
}

/** Uma mídia do post, lida do nosso storage (AGE-07.6): nunca do CDN de outra rede. */
export interface PublishMedia {
  assetId: string;
  kind: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
  mime: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  /** Link de leitura assinado de 1 h, para a rede baixar (Instagram, Facebook). */
  signedUrl(): Promise<string>;
  /** Leitura em partes, para o upload pelo servidor (TikTok, YouTube). */
  readRange(offset: number, length: number): Promise<Uint8Array>;
  openRead(): Promise<Readable>;
}

/** O que vai para a rede. `caption` já é a efetiva (`captionOverride ?? caption`). */
export interface PublishTarget {
  id: string;
  postId: string;
  platform: SocialPlatform;
  format: PostFormat;
  caption: string;
  options: Record<string, unknown>;
  media: readonly PublishMedia[];
}

/**
 * Referências do envio (container, `publish_id`, sessão de upload, id do vídeo). JSON simples,
 * guardado cifrado em `post_targets.publish_state_enc` (AGE-NF6).
 */
export type PublishState = Record<string, unknown>;

export interface PublishContext {
  credentials: PublishCredentials;
  target: PublishTarget;
  /** Estado da preparação antecipada (Regra 6) ou `null`. */
  state: PublishState | null;
  /**
   * Chamar **antes** da primeira chamada que cria algo visível na rede (ponto sem volta). Depois
   * dele, qualquer falha sem resposta vira verificação, nunca nova tentativa às cegas (AGE-10.2).
   */
  markSendStarted(): Promise<void>;
  /** Grava cada referência assim que a rede a devolve, para a verificação achar o post. */
  saveState(state: PublishState): Promise<void>;
}

export interface PublishResult {
  externalId: string;
  permalink: string | null;
}

export interface VerifyContext {
  credentials: PublishCredentials;
  target: PublishTarget;
  state: PublishState | null;
  sendStartedAt: Date;
}

/** Regra 7b. */
export type VerifyResult =
  | { status: 'PUBLISHED'; result: PublishResult }
  | { status: 'NOT_PUBLISHED' }
  | { status: 'IN_PROGRESS' }
  | { status: 'UNKNOWN' };

/** Primeiro comentário de um destino já publicado (spec 03, Regra 4). */
export interface CommentTarget {
  targetId: string;
  /** Id do post na rede (`post_targets.external_id`). */
  postExternalId: string;
  /** Texto efetivo, de `effectiveComment` do shared (o mesmo que a validação conferiu). */
  text: string;
}

export interface CommentContext {
  credentials: PublishCredentials;
  comment: CommentTarget;
  /**
   * Chamar **antes** do `POST` do comentário (ponto sem volta). Depois dele, falha sem resposta
   * vira verificação, nunca nova tentativa às cegas (CMP-NF6).
   */
  markSendStarted(): Promise<void>;
}

export interface CommentVerifyContext {
  credentials: PublishCredentials;
  comment: CommentTarget;
  sendStartedAt: Date;
}

/**
 * Regra 4.5: Instagram e Facebook listam os comentários do post, então dá para provar que o
 * comentário não saiu. Erro lançado = a rede não respondeu (o service tenta de novo mais tarde).
 */
export type CommentVerifyResult =
  { status: 'PUBLISHED'; result: PublishResult } | { status: 'NOT_PUBLISHED' };

export interface SocialPublisher {
  readonly platform: SocialPlatform;
  /**
   * Regras que dependem da conta, lidas na hora (Regra 6.3: no TikTok, `creator_info` dá as
   * privacidades e a duração máxima). Problema encontrado → `FAILED`/`VALIDATION_FAILED` antes
   * de enviar qualquer coisa.
   */
  liveIssues?(credentials: PublishCredentials, target: PublishTarget): Promise<PostIssue[]>;
  /**
   * Upload antecipado onde a rede permite (Regra 6.4). Devolve o estado ou `null` se não há o que
   * preparar. Nunca passa do ponto sem volta: `markSendStarted` não vale aqui.
   */
  prepare?(context: PublishContext): Promise<PublishState | null>;
  publish(context: PublishContext): Promise<PublishResult>;
  verify(context: VerifyContext): Promise<VerifyResult>;
  /** Apaga o que a preparação deixou na rede (AGE-04.3). */
  discardPrepared?(credentials: PublishCredentials, state: PublishState): Promise<void>;
  /** Publica o primeiro comentário no post (CMP-11.3). Só Instagram e Facebook. */
  publishComment?(context: CommentContext): Promise<PublishResult>;
  /** Procura o comentário da própria conta depois de um envio sem resposta (CMP-11.4). */
  verifyComment?(context: CommentVerifyContext): Promise<CommentVerifyResult>;
}

/**
 * A rede recusou o conteúdo ou a mídia (AGE-08.3): falha definitiva, sem nova tentativa. A
 * mensagem exibida sai de `POST_FAILURE_MESSAGES[messageKey]`, nunca do texto da rede.
 */
export class ProviderRejectedError extends Error {
  constructor(
    public readonly kind: 'CONTENT' | 'MEDIA',
    public readonly messageKey: PostFailureMessageKey,
  ) {
    super(`Publicação recusada pela rede: ${kind} ${messageKey}`);
    this.name = 'ProviderRejectedError';
  }
}

/**
 * A rede recusou o primeiro comentário (CMP-11.4): falha definitiva, sem nova tentativa, e o destino
 * continua publicado. `PERMISSION` = a conta não tem a permissão de comentar (não derruba a conta).
 */
export class CommentRejectedError extends Error {
  constructor(
    public readonly reason: 'CONTENT' | 'PERMISSION' | 'POST_UNAVAILABLE',
    public readonly messageKey: PostCommentMessageKey,
  ) {
    super(`Comentário recusado pela rede: ${reason}`);
    this.name = 'CommentRejectedError';
  }
}

/** O envio começou e não se sabe se o post saiu (AGE-10.2): só a verificação decide. */
export class PublishUncertainError extends Error {
  constructor(public readonly detail?: string) {
    super('Resultado da publicação incerto');
    this.name = 'PublishUncertainError';
  }
}

/** Não há publisher para a rede neste ambiente. */
export class PublisherNotConfiguredError extends Error {
  constructor(public readonly platform: SocialPlatform) {
    super(`Publicação não configurada para ${platform}`);
    this.name = 'PublisherNotConfiguredError';
  }
}
