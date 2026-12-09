/**
 * TikTok pelo Login Kit para Web (API v2). Acesso curto (`expires_in`, hoje 2 h) e refresh com prazo
 * próprio (`refresh_expires_in`), que muda a cada renovação: grava sempre a última resposta
 * (design, Regra 5). O grant é de um perfil só, então desconectar revoga (ADR-017).
 *
 * Sem PKCE: a documentação do Login Kit só exige `code_verifier` para apps móveis e de desktop; no
 * app Web o cliente é confidencial (`client_secret`) e o `state` assinado e de uso único segue
 * valendo (CON-11.1, design, Changelog de 09/12/2026).
 */
import { REQUIRED_SCOPES, z } from '@crmsociais/shared';
import { socialRequest, type SocialResponse } from './http';
import {
  ProviderAuthError,
  ProviderTemporaryError,
  type AccountCandidate,
  type AccountSnapshot,
  type AuthorizeInput,
  type CheckAccountInput,
  type ExchangeInput,
  type ProviderGrant,
  type SocialProvider,
} from './social-provider';

export interface TikTokAppConfig {
  clientKey: string;
  clientSecret: string;
}

const AUTHORIZE_URL = 'https://www.tiktok.com/v2/auth/authorize/';
const TOKEN_URL = 'https://open.tiktokapis.com/v2/oauth/token/';
const REVOKE_URL = 'https://open.tiktokapis.com/v2/oauth/revoke/';
const USER_INFO_URL = 'https://open.tiktokapis.com/v2/user/info/';
/** `username` exigiria o escopo `user.info.profile`, que não pedimos (design, Changelog). */
const USER_FIELDS = 'open_id,display_name,avatar_url';

const tokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  open_id: z.string().min(1),
  refresh_token: z.string().min(1),
  refresh_expires_in: z.number().positive(),
  scope: z.string().default(''),
});

/** Erros do OAuth (`/oauth/token/`, `/oauth/revoke/`): podem vir até com HTTP 200. */
const oauthErrorSchema = z.object({ error: z.string().min(1) });

const userSchema = z.object({
  data: z.object({
    user: z.object({
      open_id: z.string().min(1),
      display_name: z.string().optional(),
      avatar_url: z.string().optional(),
    }),
  }),
});

const apiErrorSchema = z.object({ error: z.object({ code: z.string() }) });

const parse = <T extends z.ZodType>(schema: T, body: unknown): z.output<T> => {
  const result = schema.safeParse(body);
  if (!result.success) throw new ProviderTemporaryError('BAD_RESPONSE');
  return result.data;
};

const isRateLimit = ({ body }: SocialResponse) =>
  apiErrorSchema.safeParse(body).data?.error.code === 'rate_limit_exceeded';

const after = (now: Date, seconds: number) => new Date(now.getTime() + seconds * 1000);

/** Escopos concedidos: a resposta do token traz uma lista separada por vírgulas. */
const scopesOf = (scope: string) =>
  scope
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);

export class TikTokProvider implements SocialProvider {
  readonly provider = 'TIKTOK';
  readonly usesPkce = false;

  constructor(
    private readonly config: TikTokAppConfig,
    private readonly now: () => Date = () => new Date(),
  ) {}

  authorizeUrl({ state, redirectUri }: AuthorizeInput): string {
    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({
      client_key: this.config.clientKey,
      response_type: 'code',
      scope: REQUIRED_SCOPES.TIKTOK.join(','),
      redirect_uri: redirectUri,
      state,
    }).toString();
    return url.toString();
  }

  async exchangeCode({ code, redirectUri }: ExchangeInput): Promise<ProviderGrant> {
    const response = await this.token('exchange_code', {
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    });
    // Código recusado na troca é falha do retorno, não acesso revogado (CON-01.9).
    if (oauthErrorSchema.safeParse(response.body).success || !response.ok) {
      throw new ProviderTemporaryError('BAD_RESPONSE');
    }
    return this.toGrant(parse(tokenSchema, response.body));
  }

  async listCandidates(grant: ProviderGrant): Promise<AccountCandidate[]> {
    const user = await this.userInfo(grant.accessToken, 'list_accounts');
    return [
      {
        platform: 'TIKTOK',
        type: 'TIKTOK_PROFILE',
        externalId: user.open_id,
        name: user.display_name || user.open_id,
        username: null,
        pictureUrl: user.avatar_url || null,
        accessToken: null,
        ineligibleReason: null,
      },
    ];
  }

  async checkAccount({ grant, externalId }: CheckAccountInput): Promise<AccountSnapshot> {
    const user = await this.userInfo(grant.accessToken, 'check_account', grant.accessExpiresAt);
    // O grant é de um perfil só: outro `open_id` quer dizer outro login (Regra 6).
    if (user.open_id !== externalId) throw new ProviderAuthError('ACCOUNT_UNAVAILABLE');
    return {
      name: user.display_name || externalId,
      username: null,
      pictureUrl: user.avatar_url || null,
      // O TikTok não tem consulta de escopos: valem os da última troca ou renovação.
      scopes: grant.scopes,
      reauthAt: grant.refreshExpiresAt,
    };
  }

  async refresh(grant: ProviderGrant): Promise<ProviderGrant> {
    if (!grant.refreshToken) throw new ProviderAuthError('TOKEN_EXPIRED');
    const response = await this.token('refresh', {
      grant_type: 'refresh_token',
      refresh_token: grant.refreshToken,
    });
    const error = oauthErrorSchema.safeParse(response.body).data?.error;
    if (error) throw this.refreshError(error, grant);
    if (!response.ok) throw new ProviderTemporaryError('BAD_RESPONSE');
    return this.toGrant(parse(tokenSchema, response.body));
  }

  /**
   * Revoga a autorização do app no perfil (CON-08.2). Com o acesso já vencido (conta em
   * `NEEDS_REAUTH` deixa de ser renovada), renova antes: revogar com o token morto falharia e o
   * refresh, ainda válido, deixaria o app autorizado. Refresh já recusado = nada mais a revogar.
   */
  async revoke(grant: ProviderGrant): Promise<void> {
    let accessToken = grant.accessToken;
    if (grant.accessExpiresAt && grant.accessExpiresAt <= this.now() && grant.refreshToken) {
      try {
        accessToken = (await this.refresh(grant)).accessToken;
      } catch (error) {
        if (error instanceof ProviderAuthError) return;
        throw error;
      }
    }
    const response = await socialRequest({
      provider: this.provider,
      operation: 'revoke',
      url: REVOKE_URL,
      method: 'POST',
      form: { ...this.app(), token: accessToken },
    });
    if (!response.ok || oauthErrorSchema.safeParse(response.body).success) {
      throw new ProviderTemporaryError('BAD_RESPONSE');
    }
  }

  private toGrant(token: z.output<typeof tokenSchema>): ProviderGrant {
    const now = this.now();
    const refreshExpiresAt = after(now, token.refresh_expires_in);
    return {
      externalUserId: token.open_id,
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      accessExpiresAt: after(now, token.expires_in),
      refreshExpiresAt,
      // A pessoa precisa entrar de novo quando o refresh vencer (tabela de provedores).
      reauthAt: refreshExpiresAt,
      scopes: scopesOf(token.scope),
    };
  }

  /**
   * Refresh recusado (Regra 6): vencido pelo prazo → `TOKEN_EXPIRED`; senão revogado. Erro do
   * nosso app (`invalid_client` e afins) ou da rede é temporário, para não derrubar contas.
   */
  private refreshError(error: string, grant: ProviderGrant): Error {
    if (error === 'invalid_grant' || error === 'access_denied') {
      const expired = grant.refreshExpiresAt !== null && grant.refreshExpiresAt <= this.now();
      return new ProviderAuthError(expired ? 'TOKEN_EXPIRED' : 'TOKEN_REVOKED');
    }
    if (error === 'invalid_scope') return new ProviderAuthError('PERMISSION_REMOVED');
    return new ProviderTemporaryError(
      error === 'server_error' || error === 'temporarily_unavailable' ? 'SERVER_ERROR' : 'BAD_RESPONSE',
    );
  }

  private app() {
    return { client_key: this.config.clientKey, client_secret: this.config.clientSecret };
  }

  private token(operation: string, form: Record<string, string>) {
    return socialRequest({
      provider: this.provider,
      operation,
      url: TOKEN_URL,
      method: 'POST',
      headers: { 'Cache-Control': 'no-cache' },
      form: { ...this.app(), ...form },
    });
  }

  private async userInfo(accessToken: string, operation: string, accessExpiresAt: Date | null = null) {
    const url = new URL(USER_INFO_URL);
    url.search = new URLSearchParams({ fields: USER_FIELDS }).toString();
    const response = await socialRequest({
      provider: this.provider,
      operation,
      url,
      headers: { Authorization: `Bearer ${accessToken}` },
      isRateLimit,
    });
    const code = apiErrorSchema.safeParse(response.body).data?.error.code;
    if (!response.ok || (code && code !== 'ok')) throw this.apiError(response.status, code, accessExpiresAt);
    return parse(userSchema, response.body).data.user;
  }

  /** Erros da API v2 (Regra 6): só o que a rede diz ser do acesso vira `NEEDS_REAUTH`. */
  private apiError(status: number, code: string | undefined, accessExpiresAt: Date | null): Error {
    if (code === 'access_token_invalid') {
      // O TikTok usa o mesmo código para acesso só vencido: aí é temporário, a renovação resolve.
      if (accessExpiresAt && accessExpiresAt <= this.now()) return new ProviderTemporaryError('BAD_RESPONSE');
      return new ProviderAuthError('TOKEN_REVOKED');
    }
    if (code === 'scope_not_authorized' || code === 'scope_permission_missed') {
      return new ProviderAuthError('PERMISSION_REMOVED');
    }
    if (status === 401 || status === 403) return new ProviderAuthError('AUTH_ERROR');
    return new ProviderTemporaryError(status >= 500 ? 'SERVER_ERROR' : 'BAD_RESPONSE');
  }
}
