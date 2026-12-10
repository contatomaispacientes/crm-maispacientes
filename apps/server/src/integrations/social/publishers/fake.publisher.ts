import { randomUUID } from 'node:crypto';
import type { PostFailureMessageKey, SocialPlatform, SocialReauthReason } from '@crmsociais/shared';
import { ProviderAuthError, ProviderTemporaryError, type ProviderTemporaryKind } from '../social-provider';
import {
  type PublishContext,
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
  readonly calls = { publish: 0, verify: 0 };
  private script: FakePublishOutcome[] = [];
  private verifyScript: (VerifyResult | Error)[] = [];

  constructor(readonly platform: SocialPlatform) {}

  /** Próximos resultados, em ordem. */
  will(...outcomes: FakePublishOutcome[]): this {
    this.script.push(...outcomes);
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

  reset(): void {
    this.verifyScript = [];
    this.latencyMs = 0;
    this.posted.length = 0;
    this.script = [];
    this.calls.publish = 0;
    this.calls.verify = 0;
  }

  async publish(context: PublishContext): Promise<PublishResult> {
    this.calls.publish += 1;
    const outcome = this.script.shift() ?? { type: 'ok' };
    if (this.latencyMs > 0) await sleep(this.latencyMs);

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
}
