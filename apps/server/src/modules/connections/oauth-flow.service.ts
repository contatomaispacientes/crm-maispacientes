import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
  type OAuthReturnError,
  type OAuthStartResult,
  PROVIDER_SLUG,
  type ProviderAvailability,
  SOCIAL_AUTH_PROVIDERS,
  SOCIAL_PLATFORMS,
  type SocialAuthProvider,
  type SocialPlatform,
  OAuthCallbackQuerySchema,
  z,
} from '@crmsociais/shared';
import { HttpStatus, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type Redis from 'ioredis';
import { DEFAULT_ERRORS, DomainException } from '../../common/filters/domain-exception.filter';
import { captureServerError } from '../../common/observability/sentry';
import { SecretCipher } from '../../common/security/secret-cipher';
import { runInTenant, tenantContext } from '../../common/tenant/tenant-context';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { REDIS } from '../../infra/redis/redis.module';
import { downloadPicture } from '../../integrations/social/picture';
import { SocialProviderRegistry } from '../../integrations/social/provider-registry';
import {
  type AccountCandidate,
  ProviderAuthError,
  type ProviderGrant,
  ProviderTemporaryError,
} from '../../integrations/social/social-provider';
import { StorageAdapter } from '../../integrations/storage/storage.adapter';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { providerNotConfigured } from './connections.errors';
import { missingScopes, newFlowId, pkcePair, readState, signState } from './oauth-state';
import { type PendingCandidate, pendingPicturePrefix, sealCandidates } from './pending-candidates';
import { SelectionService } from './selection.service';

/** CON-11.1: o fluxo vale no máximo 15 min. */
export const FLOW_TTL_MS = 15 * 60_000;
/** CON-01.8: a seleção tem 30 min depois da autorização. */
export const PENDING_GRANT_TTL_MS = 30 * 60_000;
const PICTURE_CONCURRENCY = 4;

const flowKey = (flowId: string) => `oauth:flow:${flowId}`;

/** O que fica no Redis entre o início e o retorno (design, Regra 1). */
const FlowSchema = z.strictObject({
  agencyId: z.uuid(),
  locationId: z.uuid(),
  actor: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('user'), userId: z.uuid() }),
    z.strictObject({ kind: z.literal('invite'), inviteId: z.uuid() }),
  ]),
  provider: z.enum(SOCIAL_AUTH_PROVIDERS),
  mode: z.enum(['connect', 'reconnect']),
  /** Só no modo `reconnect`: a conta que a pessoa quer reconectar (CON-07). */
  accountId: z.uuid().optional(),
  /** Só pelo convite: as redes liberadas. Candidato de outra rede não vai para a seleção (CON-09.1). */
  platforms: z.array(z.enum(SOCIAL_PLATFORMS)).optional(),
  codeVerifier: z.string().optional(),
});
type Flow = z.infer<typeof FlowSchema>;

/** Código de saída do callback: os da lista do front, mais o genérico de erro inesperado. */
type ReturnError = OAuthReturnError | 'INTERNAL_ERROR';

/** Sai como 302 para `/conexao/retorno`; nunca vira JSON. */
class CallbackExit extends Error {
  constructor(
    readonly code: ReturnError,
    readonly extra: Record<string, string> = {},
  ) {
    super(code);
  }
}

const SLUG_TO_PROVIDER = new Map<string, SocialAuthProvider>(
  SOCIAL_AUTH_PROVIDERS.map((provider) => [PROVIDER_SLUG[provider], provider]),
);

/** Mede o tempo gasto na rede, que o NF4 não conta. */
class Stopwatch {
  private readonly startedAt = performance.now();
  private platformMs = 0;

  async platform<T>(call: () => Promise<T>): Promise<T> {
    const startedAt = performance.now();
    try {
      return await call();
    } finally {
      this.platformMs += performance.now() - startedAt;
    }
  }

  ownMs() {
    return Math.round(performance.now() - this.startedAt - this.platformMs);
  }
}

/**
 * Início do fluxo e callback OAuth (design, Regras 1 e 2). O retorno da rede só grava o grant
 * `PENDING`; as contas nascem na confirmação (CON-01.2).
 */
@Injectable()
export class OAuthFlowService {
  private readonly logger = new Logger(OAuthFlowService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly providers: SocialProviderRegistry,
    private readonly storage: StorageAdapter,
    private readonly cipher: SecretCipher,
    private readonly selection: SelectionService,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** CON-01.1, CON-02.2: os quatro provedores, com o que tem credenciais marcado. */
  availability(): ProviderAvailability[] {
    return SOCIAL_AUTH_PROVIDERS.map((provider) => ({
      provider,
      configured: this.providers.isConfigured(provider),
    }));
  }

  /** CON-01.1, CON-11.1: grava o fluxo (15 min) e devolve a URL de consentimento. */
  async start(locationId: string, userId: string, provider: SocialAuthProvider): Promise<OAuthStartResult> {
    return this.begin({ locationId, actor: { kind: 'user', userId }, provider, mode: 'connect' });
  }

  /**
   * CON-10.2: o mesmo fluxo pelo convite, com o convite como ator. Quem chama já conferiu o token
   * e que o provedor atende alguma rede do convite (design, Regra 1.1).
   */
  async startForInvite(
    locationId: string,
    inviteId: string,
    platforms: SocialPlatform[],
    provider: SocialAuthProvider,
  ): Promise<OAuthStartResult> {
    return this.begin({
      locationId,
      actor: { kind: 'invite', inviteId },
      provider,
      mode: 'connect',
      platforms,
    });
  }

  /**
   * CON-07.1–07.3: reconectar uma conta da sub-conta. O caminho é o da última conexão; só o
   * Instagram pode trocar entre o Facebook e o Unified Login. Conta de outra sub-conta → 404.
   */
  async reconnect(
    locationId: string,
    userId: string,
    accountId: string,
    provider?: SocialAuthProvider,
  ): Promise<OAuthStartResult> {
    const account = await this.prisma.db.socialAccount.findFirst({
      where: { id: accountId, locationId },
      select: { platform: true, authProvider: true },
    });
    if (!account) throw new NotFoundException();
    if (provider && account.platform !== 'INSTAGRAM') {
      throw new DomainException(
        'VALIDATION_ERROR',
        'Só o Instagram escolhe o caminho da reconexão',
        HttpStatus.BAD_REQUEST,
      );
    }
    return this.begin({
      locationId,
      actor: { kind: 'user', userId },
      provider: provider ?? account.authProvider,
      mode: 'reconnect',
      accountId,
    });
  }

  private async begin(input: {
    locationId: string;
    actor: Flow['actor'];
    provider: SocialAuthProvider;
    mode: Flow['mode'];
    accountId?: string;
    platforms?: SocialPlatform[];
  }): Promise<OAuthStartResult> {
    const { locationId, actor, provider, mode, accountId, platforms } = input;
    if (!this.providers.isConfigured(provider)) throw providerNotConfigured();
    const adapter = this.providers.get(provider);
    const flowId = newFlowId();
    const pkce = adapter.usesPkce ? pkcePair() : undefined;
    const flow: Flow = {
      agencyId: tenantContext.get().agencyId!,
      locationId,
      actor,
      provider,
      mode,
      ...(accountId && { accountId }),
      ...(platforms && { platforms }),
      ...(pkce && { codeVerifier: pkce.verifier }),
    };
    try {
      await this.redis.set(flowKey(flowId), JSON.stringify(flow), 'PX', FLOW_TTL_MS);
    } catch {
      throw new DomainException(
        DEFAULT_ERRORS[503]!.code,
        DEFAULT_ERRORS[503]!.message,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return {
      authorizeUrl: adapter.authorizeUrl({
        state: signState(flowId, this.env.HASH_SECRET),
        redirectUri: this.redirectUri(provider),
        codeChallenge: pkce?.challenge,
      }),
    };
  }

  /**
   * Retorno da rede (design, Regra 2). Devolve a URL do 302: `?grant=<id>` ou `?erro=<CÓDIGO>`.
   * Nada é gravado no banco antes do último passo, então qualquer falha sai sem estado parcial.
   */
  async callback(slug: string, rawQuery: unknown): Promise<string> {
    const clock = new Stopwatch();
    let provider: SocialAuthProvider | undefined;
    let outcome = 'grant';
    try {
      const flow = await this.takeFlow(slug, rawQuery);
      provider = flow.provider;
      const { code, error } = OAuthCallbackQuerySchema.parse(rawQuery);
      if (error || !code) throw new CallbackExit('OAUTH_DENIED');
      const result = await runInTenant(
        {
          agencyId: flow.agencyId,
          locationId: flow.locationId,
          ...(flow.actor.kind === 'user' && { userId: flow.actor.userId }),
        },
        () => this.connect(flow, code, clock),
      );
      if ('reconectada' in result) outcome = 'reconnected';
      return this.returnUrl(result);
    } catch (error) {
      const exit = this.toExit(error);
      outcome = exit.code;
      return this.returnUrl({ erro: exit.code, ...exit.extra });
    } finally {
      this.logger.log({ msg: 'oauth_callback_own_ms', provider, outcome, ms: clock.ownMs() });
    }
  }

  /** CON-11.2: assinatura, uso único (`GETDEL`) e provedor da rota. Nada disso troca o código. */
  private async takeFlow(slug: string, rawQuery: unknown): Promise<Flow> {
    const provider = SLUG_TO_PROVIDER.get(slug);
    const query = OAuthCallbackQuerySchema.safeParse(rawQuery);
    const flowId = query.success ? readState(query.data.state, this.env.HASH_SECRET) : null;
    if (!provider || !flowId) throw new CallbackExit('OAUTH_STATE_INVALID');
    const stored = await this.redis.getdel(flowKey(flowId));
    const flow = stored === null ? undefined : FlowSchema.safeParse(JSON.parse(stored)).data;
    if (!flow || flow.provider !== provider) throw new CallbackExit('OAUTH_STATE_INVALID');
    return flow;
  }

  private async connect(
    flow: Flow,
    code: string,
    clock: Stopwatch,
  ): Promise<{ grant: string } | { reconectada: string }> {
    const adapter = this.providers.get(flow.provider);
    const grant = await clock.platform(() =>
      adapter.exchangeCode({
        code,
        redirectUri: this.redirectUri(flow.provider),
        codeVerifier: flow.codeVerifier,
      }),
    );

    const missing = missingScopes(flow.provider, grant.scopes);
    if (missing.length > 0) {
      // O token obtido é descartado (CON-01.6).
      throw new CallbackExit('OAUTH_SCOPES_MISSING', { rede: flow.provider, faltam: missing.join(',') });
    }

    const listed = await clock.platform(() => adapter.listCandidates(grant));
    // Pelo convite, só as redes liberadas chegam à seleção (CON-09.1, CON-10.3).
    const candidates = flow.platforms
      ? listed.filter((candidate) => flow.platforms!.includes(candidate.platform))
      : listed;
    if (!candidates.some((candidate) => candidate.ineligibleReason === null)) {
      throw new CallbackExit('NO_ELIGIBLE_ACCOUNTS', { rede: flow.provider });
    }

    if (flow.mode === 'reconnect')
      return { reconectada: await this.reconnectAccount(flow, grant, candidates, clock) };

    const grantId = randomUUID();
    const pictures = await clock.platform(() => this.copyPictures(flow.locationId, grantId, candidates));
    try {
      await this.savePendingGrant(flow, grantId, grant, candidates, pictures);
    } catch (error) {
      await this.discardPictures(pictures);
      throw error;
    }
    return { grant: grantId };
  }

  /**
   * Regra 2, passo 7 (CON-07): o login tem de enxergar a conta; então roda a Regra 3 só com ela.
   * Outro login → `RECONNECT_ACCOUNT_MISMATCH`, e a conta fica como estava (CON-07.2).
   */
  private async reconnectAccount(
    flow: Flow,
    grant: ProviderGrant,
    candidates: AccountCandidate[],
    clock: Stopwatch,
  ): Promise<string> {
    const account = await this.prisma.db.socialAccount.findFirst({
      where: { id: flow.accountId, locationId: flow.locationId },
      select: { platform: true, externalId: true },
    });
    const match = account
      ? candidates.find((c) => c.platform === account.platform && c.externalId === account.externalId)
      : undefined;
    if (!match || flow.actor.kind !== 'user') throw new CallbackExit('RECONNECT_ACCOUNT_MISMATCH');
    if (match.ineligibleReason !== null)
      throw new CallbackExit('NO_ELIGIBLE_ACCOUNTS', { rede: flow.provider });

    const grantId = randomUUID();
    const pictures = await clock.platform(() => this.copyPictures(flow.locationId, grantId, [match]));
    try {
      return await this.selection.reconnect(
        flow.locationId,
        { userId: flow.actor.userId },
        grantId,
        match.externalId,
        (tx) => this.savePendingGrant(flow, grantId, grant, [match], pictures, tx),
      );
    } catch (error) {
      await this.discardPictures(pictures);
      if (error instanceof DomainException && error.code === 'ACCOUNT_ALREADY_CONNECTED') {
        throw new CallbackExit('ACCOUNT_ALREADY_CONNECTED');
      }
      throw error;
    }
  }

  /** CON-01.2: grant `PENDING` com tokens e candidatos cifrados, válido por 30 min. */
  private async savePendingGrant(
    flow: Flow,
    grantId: string,
    grant: ProviderGrant,
    candidates: AccountCandidate[],
    pictures: (string | null)[],
    tx?: TenantTx,
  ): Promise<void> {
    const pending: PendingCandidate[] = candidates.map((candidate, index) => ({
      platform: candidate.platform,
      type: candidate.type,
      externalId: candidate.externalId,
      name: candidate.name,
      username: candidate.username,
      pictureKey: pictures[index] ?? null,
      accessToken: candidate.accessToken,
      ineligibleReason: candidate.ineligibleReason,
    }));
    await (tx ?? this.prisma.db).socialGrant.create({
      data: {
        id: grantId,
        locationId: flow.locationId,
        authProvider: flow.provider,
        externalUserId: grant.externalUserId,
        status: 'PENDING',
        accessTokenEnc: this.cipher.encrypt(grant.accessToken),
        refreshTokenEnc: grant.refreshToken === null ? null : this.cipher.encrypt(grant.refreshToken),
        accessExpiresAt: grant.accessExpiresAt,
        refreshExpiresAt: grant.refreshExpiresAt,
        reauthAt: grant.reauthAt,
        scopes: grant.scopes,
        pendingCandidatesEnc: sealCandidates(this.cipher, pending),
        pendingExpiresAt: new Date(Date.now() + PENDING_GRANT_TTL_MS),
        ...(flow.actor.kind === 'user'
          ? { createdByUserId: flow.actor.userId }
          : { inviteId: flow.actor.inviteId }),
      },
    });
  }

  /** Até 4 downloads ao mesmo tempo, 3 s cada; falha = sem foto (CON-04.4). Devolve a chave por candidato. */
  private async copyPictures(
    locationId: string,
    grantId: string,
    candidates: AccountCandidate[],
  ): Promise<(string | null)[]> {
    const keys: (string | null)[] = candidates.map(() => null);
    const allowHttp = this.env.NODE_ENV === 'test';
    let next = 0;
    const worker = async () => {
      while (next < candidates.length) {
        const index = next++;
        const url = candidates[index]!.pictureUrl;
        if (!url) continue;
        const picture = await downloadPicture(url, { allowHttp });
        if (!picture) continue;
        const key = `${pendingPicturePrefix(locationId, grantId)}${index}`;
        try {
          await this.storage.put(key, picture.bytes, picture.mime);
          keys[index] = key;
        } catch {
          this.logger.warn({ msg: 'oauth_picture_store_failed', locationId, grantId });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PICTURE_CONCURRENCY, candidates.length) }, worker));
    return keys;
  }

  private async discardPictures(keys: (string | null)[]): Promise<void> {
    await Promise.all(
      keys.filter((key) => key !== null).map((key) => this.storage.delete(key).catch(() => undefined)),
    );
  }

  /** CON-01.9: a rede fora vira `PLATFORM_UNAVAILABLE`; o resto inesperado vai ao Sentry. */
  private toExit(error: unknown): CallbackExit {
    if (error instanceof CallbackExit) return error;
    // Código recusado ou acesso negado na troca: a pessoa só pode tentar de novo.
    if (error instanceof ProviderTemporaryError || error instanceof ProviderAuthError) {
      return new CallbackExit('PLATFORM_UNAVAILABLE');
    }
    captureServerError(error);
    this.logger.error({
      msg: 'oauth_callback_failed',
      error: error instanceof Error ? error.name : 'unknown',
    });
    return new CallbackExit('INTERNAL_ERROR');
  }

  private redirectUri(provider: SocialAuthProvider) {
    return `${this.appUrl()}/api/v1/oauth/${PROVIDER_SLUG[provider]}/callback`;
  }

  private returnUrl(params: Record<string, string>) {
    return `${this.appUrl()}/conexao/retorno?${new URLSearchParams(params).toString()}`;
  }

  private appUrl() {
    return this.env.APP_URL.replace(/\/+$/, '');
  }
}
