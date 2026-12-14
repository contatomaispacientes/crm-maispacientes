import { randomUUID } from 'node:crypto';
import type {
  PostFailureMessageKey,
  PostIssue,
  SocialPlatform,
  SocialReauthReason,
} from '@crmsociais/shared';
import { ProviderAuthError, ProviderTemporaryError, type ProviderTemporaryKind } from '../social-provider';
import {
  type CommentContext,
  CommentRejectedError,
  type CommentVerifyContext,
  type CommentVerifyResult,
  type PublishContext,
  type PublishCredentials,
  type PublishTarget,
  type PublishResult,
  type PublishState,
  ProviderRejectedError,
  PublishUncertainError,
  type SocialPublisher,
  type VerifyContext,
  type VerifyResult,
} from './social-publisher';

/** O que a próxima chamada a `publish` faz. Sem roteiro, publica. */
export type FakePublishOutcome =
  | { type: 'ok' }
  | { type: 'reject'; kind: 'CONTENT' | 'MEDIA'; messageKey: PostFailureMessageKey }
  | { type: 'auth'; reason: SocialReauthReason }
  /** Falha temporária; com `afterSend`, depois do ponto sem volta (o post sai, a resposta não). */
  | { type: 'temporary'; kind?: ProviderTemporaryKind; afterSend?: boolean }
  /** O post sai na rede e o processo "cai" antes de saber. */
  | { type: 'crash-after-send' };

/** O que a próxima chamada a `prepare` faz. Sem roteiro, prepara. */
export type FakePrepareOutcome =
  | { type: 'ok' }
  | { type: 'reject'; kind: 'CONTENT' | 'MEDIA'; messageKey: PostFailureMessageKey }
  | { type: 'auth'; reason: SocialReauthReason }
  | { type: 'temporary'; kind?: ProviderTemporaryKind };

/** O que a próxima chamada a `publishComment` faz. Sem roteiro, comenta. */
export type FakeCommentOutcome =
  | { type: 'ok' }
  | { type: 'reject' }
  | { type: 'permission' }
  | { type: 'post-unavailable' }
  | { type: 'auth'; reason: SocialReauthReason }
  /** Falha temporária; com `afterSend`, o comentário sai e a resposta não chega. */
  | { type: 'temporary'; kind?: ProviderTemporaryKind; afterSend?: boolean };

export interface FakeNetworkComment {
  externalId: string;
  targetId: string;
  postExternalId: string;
  text: string;
  at: Date;
}

export interface FakeNetworkPost {
  externalId: string;
  targetId: string;
  platform: SocialPlatform;
  at: Date;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Publisher falso, só com `NODE_ENV=test` (AGE-NF8): latência, recusa, erro de acesso, temporário e
 * "queda" depois do ponto sem volta, configuráveis por teste. Cada post que "sai na rede" fica em
 * `posted`: é por ele que os testes provam que nada sai duas vezes.
 */
export class FakePublisher implements SocialPublisher {
  latencyMs = 0;
  readonly posted: FakeNetworkPost[] = [];
  readonly calls = { publish: 0, verify: 0, prepare: 0, liveIssues: 0, comment: 0, verifyComment: 0 };
  /** Cada comentário que "saiu na rede": prova que nenhum sai duas vezes (CMP-NF6). */
  readonly comments: FakeNetworkComment[] = [];
  /** `publish` em andamento agora e o máximo já visto ao mesmo tempo (limites de saída, Regra 12). */
  inFlight = 0;
  maxInFlight = 0;
  /** O que a preparação deixou "na rede" e ainda não foi usado nem descartado. */
  readonly prepared = new Map<string, { targetId: string }>();
  /** Estados recebidos por `discardPrepared`, em ordem. */
  readonly discarded: PublishState[] = [];
  /** Estado recebido em cada `publish` (o preparado ou `null`), em ordem. */
  readonly publishStates: (PublishState | null)[] = [];
  /** Problemas devolvidos por `liveIssues` (regras vivas da conta). */
  liveProblems: PostIssue[] = [];
  private script: FakePublishOutcome[] = [];
  private prepareScript: FakePrepareOutcome[] = [];
  private verifyScript: (VerifyResult | Error)[] = [];
  private commentScript: FakeCommentOutcome[] = [];
  private verifyCommentScript: (CommentVerifyResult | Error)[] = [];

  constructor(readonly platform: SocialPlatform) {}

  /** Próximos resultados, em ordem. */
  will(...outcomes: FakePublishOutcome[]): this {
    this.script.push(...outcomes);
    return this;
  }

  /** Próximos resultados do `prepare`, em ordem. */
  willPrepare(...outcomes: FakePrepareOutcome[]): this {
    this.prepareScript.push(...outcomes);
    return this;
  }

  /**
   * Próximos resultados do `verify`, em ordem (um `Error` é lançado). Sem roteiro, responde pelo
   * que está em `posted`: `PUBLISHED` ou `NOT_PUBLISHED`.
   */
  willVerify(...results: (VerifyResult | Error)[]): this {
    this.verifyScript.push(...results);
    return this;
  }

  /** Próximos resultados do `publishComment`, em ordem. */
  willComment(...outcomes: FakeCommentOutcome[]): this {
    this.commentScript.push(...outcomes);
    return this;
  }

  /** Próximos resultados do `verifyComment`; sem roteiro, responde pelo que está em `comments`. */
  willVerifyComment(...results: (CommentVerifyResult | Error)[]): this {
    this.verifyCommentScript.push(...results);
    return this;
  }

  reset(): void {
    this.verifyScript = [];
    this.commentScript = [];
    this.verifyCommentScript = [];
    this.comments.length = 0;
    this.calls.comment = 0;
    this.calls.verifyComment = 0;
    this.latencyMs = 0;
    this.posted.length = 0;
    this.script = [];
    this.prepareScript = [];
    this.prepared.clear();
    this.discarded.length = 0;
    this.publishStates.length = 0;
    this.liveProblems = [];
    this.calls.publish = 0;
    this.calls.verify = 0;
    this.calls.prepare = 0;
    this.calls.liveIssues = 0;
    this.inFlight = 0;
    this.maxInFlight = 0;
  }

  liveIssues(_credentials: PublishCredentials, _target: PublishTarget): Promise<PostIssue[]> {
    this.calls.liveIssues += 1;
    return Promise.resolve(this.liveProblems);
  }

  async prepare(context: PublishContext): Promise<PublishState | null> {
    this.calls.prepare += 1;
    const outcome = this.prepareScript.shift() ?? { type: 'ok' };
    if (this.latencyMs > 0) await sleep(this.latencyMs);
    if (outcome.type === 'reject') throw new ProviderRejectedError(outcome.kind, outcome.messageKey);
    if (outcome.type === 'auth') throw new ProviderAuthError(outcome.reason);
    if (outcome.type === 'temporary') throw new ProviderTemporaryError(outcome.kind ?? 'SERVER_ERROR');
    const preparedId = `prep-${randomUUID()}`;
    this.prepared.set(preparedId, { targetId: context.target.id });
    return { preparedId } satisfies PublishState;
  }

  discardPrepared(_credentials: PublishCredentials, state: PublishState): Promise<void> {
    this.discarded.push(state);
    if (typeof state.preparedId === 'string') this.prepared.delete(state.preparedId);
    return Promise.resolve();
  }

  async publish(context: PublishContext): Promise<PublishResult> {
    this.calls.publish += 1;
    this.publishStates.push(context.state);
    // O que foi preparado vira o post: some da lista do que falta descartar.
    if (typeof context.state?.preparedId === 'string') this.prepared.delete(context.state.preparedId);
    const outcome = this.script.shift() ?? { type: 'ok' };
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      if (this.latencyMs > 0) await sleep(this.latencyMs);
    } finally {
      this.inFlight -= 1;
    }

    if (outcome.type === 'reject') throw new ProviderRejectedError(outcome.kind, outcome.messageKey);
    if (outcome.type === 'auth') throw new ProviderAuthError(outcome.reason);
    if (outcome.type === 'temporary' && !outcome.afterSend) {
      throw new ProviderTemporaryError(outcome.kind ?? 'SERVER_ERROR');
    }

    await context.markSendStarted();
    const externalId = `fake-${this.platform.toLowerCase()}-${randomUUID()}`;
    await context.saveState({ remoteId: externalId } satisfies PublishState);
    this.posted.push({ externalId, targetId: context.target.id, platform: this.platform, at: new Date() });

    if (outcome.type === 'temporary') throw new ProviderTemporaryError(outcome.kind ?? 'TIMEOUT');
    if (outcome.type === 'crash-after-send') throw new PublishUncertainError('crash');
    return { externalId, permalink: `https://social.invalid/${this.platform.toLowerCase()}/${externalId}` };
  }

  verify(context: VerifyContext): Promise<VerifyResult> {
    this.calls.verify += 1;
    const scripted = this.verifyScript.shift();
    if (scripted instanceof Error) return Promise.reject(scripted);
    if (scripted) return Promise.resolve(scripted);
    const found = this.posted.find((p) => p.targetId === context.target.id);
    return Promise.resolve(
      found
        ? {
            status: 'PUBLISHED',
            result: {
              externalId: found.externalId,
              permalink: `https://social.invalid/${this.platform.toLowerCase()}/${found.externalId}`,
            },
          }
        : { status: 'NOT_PUBLISHED' },
    );
  }

  async publishComment({ comment, markSendStarted }: CommentContext): Promise<PublishResult> {
    this.calls.comment += 1;
    const outcome = this.commentScript.shift() ?? { type: 'ok' };
    if (this.latencyMs > 0) await sleep(this.latencyMs);
    if (outcome.type === 'reject') throw new CommentRejectedError('CONTENT', 'CONTENT_REJECTED');
    if (outcome.type === 'permission') throw new CommentRejectedError('PERMISSION', 'PERMISSION_MISSING');
    if (outcome.type === 'post-unavailable') {
      throw new CommentRejectedError('POST_UNAVAILABLE', 'POST_UNAVAILABLE');
    }
    if (outcome.type === 'auth') throw new ProviderAuthError(outcome.reason);
    if (outcome.type === 'temporary' && !outcome.afterSend) {
      throw new ProviderTemporaryError(outcome.kind ?? 'SERVER_ERROR');
    }

    await markSendStarted();
    const externalId = `fake-comment-${randomUUID()}`;
    this.comments.push({
      externalId,
      targetId: comment.targetId,
      postExternalId: comment.postExternalId,
      text: comment.text,
      at: new Date(),
    });
    if (outcome.type === 'temporary') throw new ProviderTemporaryError(outcome.kind ?? 'TIMEOUT');
    return {
      externalId,
      permalink: this.platform === 'FACEBOOK' ? `https://social.invalid/comment/${externalId}` : null,
    };
  }

  verifyComment({ comment }: CommentVerifyContext): Promise<CommentVerifyResult> {
    this.calls.verifyComment += 1;
    const scripted = this.verifyCommentScript.shift();
    if (scripted instanceof Error) return Promise.reject(scripted);
    if (scripted) return Promise.resolve(scripted);
    const found = this.comments.find((c) => c.targetId === comment.targetId);
    return Promise.resolve(
      found
        ? { status: 'PUBLISHED', result: { externalId: found.externalId, permalink: null } }
        : { status: 'NOT_PUBLISHED' },
    );
  }
}
