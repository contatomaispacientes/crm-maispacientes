/**
 * Adapter falso (CON-NF2), só com `NODE_ENV=test`: sem rede, com resposta e falha configuráveis
 * por teste. Pegue a instância com `app.get(SocialProviderRegistry).get(<provedor>)`.
 */
import {
  PROVIDER_PLATFORMS,
  REQUIRED_SCOPES,
  type SocialAccountType,
  type SocialAuthProvider,
  type SocialPlatform,
} from '@crmsociais/shared';
import type { Env } from '../../config/env';
import type {
  AccountCandidate,
  AccountSnapshot,
  AuthorizeInput,
  CheckAccountInput,
  ExchangeInput,
  ProviderGrant,
  SocialProvider,
} from './social-provider';

export type FakeMethod = 'exchangeCode' | 'listCandidates' | 'checkAccount' | 'refresh' | 'revoke';

const ACCOUNT_TYPE: Record<SocialPlatform, SocialAccountType> = {
  FACEBOOK: 'FACEBOOK_PAGE',
  INSTAGRAM: 'INSTAGRAM_BUSINESS',
  TIKTOK: 'TIKTOK_PROFILE',
  YOUTUBE: 'YOUTUBE_CHANNEL',
};

export class FakeSocialProvider implements SocialProvider {
  readonly usesPkce: boolean;
  readonly refresh?: (grant: ProviderGrant) => Promise<ProviderGrant>;
  readonly revoke?: (grant: ProviderGrant) => Promise<void>;

  /** Devolvido por `exchangeCode` e `refresh`. */
  grant!: ProviderGrant;
  /** Devolvidos por `listCandidates` e usados por `checkAccount`. */
  candidates!: AccountCandidate[];
  calls: { method: FakeMethod; input: unknown }[] = [];
  private failures = new Map<FakeMethod, Error[]>();

  constructor(
    readonly provider: SocialAuthProvider,
    env: Pick<Env, 'NODE_ENV'>,
  ) {
    if (env.NODE_ENV !== 'test') throw new Error('FakeSocialProvider só existe com NODE_ENV=test');
    // O TikTok real (app Web) não usa PKCE; o falso mantém, para os testes de integração exercitarem
    // o PKCE com um provedor configurado no ambiente de teste (o Google ainda não tem credenciais lá).
    this.usesPkce = provider === 'TIKTOK' || provider === 'GOOGLE';
    // Mesmas capacidades da rede real (tabela do design): a Meta não renova; só o TikTok revoga.
    if (provider === 'TIKTOK' || provider === 'GOOGLE') {
      this.refresh = async (grant) => {
        this.record('refresh', grant);
        return { ...this.grant };
      };
    }
    if (provider === 'TIKTOK') {
      this.revoke = async (grant) => this.record('revoke', grant);
    }
    this.reset();
  }

  reset() {
    this.calls = [];
    this.failures.clear();
    this.grant = {
      externalUserId: `fake-user-${this.provider}`,
      accessToken: 'fake-access-token',
      refreshToken: 'fake-refresh-token',
      accessExpiresAt: null,
      refreshExpiresAt: null,
      reauthAt: null,
      scopes: [...REQUIRED_SCOPES[this.provider]],
    };
    this.candidates = PROVIDER_PLATFORMS[this.provider].map((platform) => ({
      platform,
      type: ACCOUNT_TYPE[platform],
      externalId: `fake-${platform.toLowerCase()}`,
      name: `Conta ${platform}`,
      username: null,
      pictureUrl: null,
      accessToken: platform === 'FACEBOOK' ? 'fake-page-token' : null,
      ineligibleReason: null,
    }));
  }

  /** A próxima chamada de `method` lança `error`; as seguintes voltam ao normal. */
  failNext(method: FakeMethod, error: Error) {
    this.failures.set(method, [...(this.failures.get(method) ?? []), error]);
  }

  authorizeUrl({ state, redirectUri, codeChallenge }: AuthorizeInput): string {
    const url = new URL('https://fake.social.invalid/authorize');
    url.searchParams.set('state', state);
    url.searchParams.set('redirect_uri', redirectUri);
    if (codeChallenge) url.searchParams.set('code_challenge', codeChallenge);
    return url.toString();
  }

  async exchangeCode(input: ExchangeInput): Promise<ProviderGrant> {
    this.record('exchangeCode', input);
    return { ...this.grant };
  }

  async listCandidates(grant: ProviderGrant): Promise<AccountCandidate[]> {
    this.record('listCandidates', grant);
    return this.candidates.map((candidate) => ({ ...candidate }));
  }

  async checkAccount(input: CheckAccountInput): Promise<AccountSnapshot> {
    this.record('checkAccount', input);
    const found = this.candidates.find((candidate) => candidate.externalId === input.externalId);
    return {
      name: found?.name ?? `Conta ${input.platform}`,
      username: found?.username ?? null,
      pictureUrl: found?.pictureUrl ?? null,
      scopes: [...this.grant.scopes],
      reauthAt: this.grant.reauthAt,
    };
  }

  private record(method: FakeMethod, input: unknown) {
    this.calls.push({ method, input });
    const failure = this.failures.get(method)?.shift();
    if (failure) throw failure;
  }
}
