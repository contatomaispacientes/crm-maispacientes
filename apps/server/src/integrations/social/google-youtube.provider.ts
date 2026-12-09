/**
 * YouTube pelo OAuth do Google (PKCE, `access_type=offline`). Acesso de 1 h, renovado no uso
 * (janela de 5 min, Regra 5); o refresh não tem data com o app em produção (em "Testing", vence em
 * 7 dias). Não revoga: `oauth2.googleapis.com/revoke` derrubaria a autorização da conta Google
 * inteira, que pode ter canais em outras sub-contas (ADR-017).
 *
 * O `sub` do Google (id do grant) vem do `id_token` da resposta do token, por isso o consentimento
 * pede também `openid` (design, Changelog de 09/12/2026). O `id_token` chega direto do endpoint do
 * Google por HTTPS: a documentação do OpenID dispensa conferir a assinatura nesse caso.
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

export interface GoogleAppConfig {
  clientId: string;
  clientSecret: string;
}

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const TOKEN_INFO_URL = 'https://oauth2.googleapis.com/tokeninfo';
const CHANNELS_URL = 'https://www.googleapis.com/youtube/v3/channels';
/** Teto de canais lidos numa conta (uma página da API). */
const MAX_CHANNELS = '50';

const tokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().default(''),
  id_token: z.string().optional(),
});

const oauthErrorSchema = z.object({ error: z.string().min(1) });

const channelSchema = z.object({
  id: z.string().min(1),
  snippet: z
    .object({
      title: z.string().optional(),
      customUrl: z.string().optional(),
      thumbnails: z
        .object({
          default: z.object({ url: z.string() }).optional(),
          medium: z.object({ url: z.string() }).optional(),
        })
        .optional(),
    })
    .optional(),
});
const channelsSchema = z.object({ items: z.array(channelSchema).default([]) });

const tokenInfoSchema = z.object({ scope: z.string().default('') });

/** Erro das APIs do Google: `error.errors[].reason` diz o motivo (quota, permissão…). */
const apiErrorSchema = z.object({
  error: z.object({
    code: z.number().optional(),
    errors: z.array(z.object({ reason: z.string().optional() })).optional(),
  }),
});

const RATE_LIMIT_REASONS = new Set([
  'quotaExceeded',
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'dailyLimitExceeded',
]);

const reasonsOf = (body: unknown) =>
  (apiErrorSchema.safeParse(body).data?.error.errors ?? []).map((item) => item.reason ?? '');

const isRateLimit = ({ status, body }: SocialResponse) =>
  status === 403 && reasonsOf(body).some((reason) => RATE_LIMIT_REASONS.has(reason));

const parse = <T extends z.ZodType>(schema: T, body: unknown): z.output<T> => {
  const result = schema.safeParse(body);
  if (!result.success) throw new ProviderTemporaryError('BAD_RESPONSE');
  return result.data;
};

const scopesOf = (scope: string) => scope.split(/\s+/).filter(Boolean);

/** `sub` do `id_token` (JWT): só o payload, sem conferir a assinatura (ver o topo do arquivo). */
function subjectOf(idToken: string | undefined): string {
  const payload = idToken?.split('.')[1];
  if (!payload) throw new ProviderTemporaryError('BAD_RESPONSE');
  try {
    const { sub } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { sub?: unknown };
    if (typeof sub === 'string' && sub) return sub;
  } catch {
    // Cai no erro abaixo.
  }
  throw new ProviderTemporaryError('BAD_RESPONSE');
}

export class GoogleYouTubeProvider implements SocialProvider {
  readonly provider = 'GOOGLE';
  readonly usesPkce = true;

  constructor(
    private readonly config: GoogleAppConfig,
    private readonly now: () => Date = () => new Date(),
  ) {}

  authorizeUrl({ state, redirectUri, codeChallenge }: AuthorizeInput): string {
    if (!codeChallenge) throw new Error('O Google exige o desafio PKCE');
    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: ['openid', ...REQUIRED_SCOPES.GOOGLE].join(' '),
      state,
      // Refresh para renovar sem a pessoa, e consentimento sempre: sem ele o refresh não volta
      // numa segunda autorização (CON-05.1).
      access_type: 'offline',
      prompt: 'consent',
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    }).toString();
    return url.toString();
  }

  async exchangeCode({ code, redirectUri, codeVerifier }: ExchangeInput): Promise<ProviderGrant> {
    const response = await this.token('exchange_code', {
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      ...(codeVerifier && { code_verifier: codeVerifier }),
    });
    // Código recusado na troca é falha do retorno, não acesso revogado (CON-01.9).
    if (!response.ok) throw new ProviderTemporaryError('BAD_RESPONSE');
    const token = parse(tokenSchema, response.body);
    // Sem refresh não há renovação automática: com `prompt=consent` ele sempre vem.
    if (!token.refresh_token) throw new ProviderTemporaryError('BAD_RESPONSE');
    return {
      externalUserId: subjectOf(token.id_token),
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      accessExpiresAt: this.after(token.expires_in),
      refreshExpiresAt: null,
      reauthAt: null,
      scopes: scopesOf(token.scope),
    };
  }

  async listCandidates(grant: ProviderGrant): Promise<AccountCandidate[]> {
    const items = await this.channels(grant, 'list_accounts');
    // Sem canal, a lista vazia vira `NO_ELIGIBLE_ACCOUNTS` com a dica do provedor (CON-01.7).
    return items.map((channel) => ({
      platform: 'YOUTUBE' as const,
      type: 'YOUTUBE_CHANNEL' as const,
      externalId: channel.id,
      name: channel.snippet?.title || channel.id,
      username: channel.snippet?.customUrl?.replace(/^@/, '') || null,
      pictureUrl:
        channel.snippet?.thumbnails?.medium?.url ?? channel.snippet?.thumbnails?.default?.url ?? null,
      accessToken: null,
      ineligibleReason: null,
    }));
  }

  async checkAccount({ grant, externalId }: CheckAccountInput): Promise<AccountSnapshot> {
    const info = await this.tokenInfo(grant);
    const items = await this.channels(grant, 'check_account');
    const channel = items.find((item) => item.id === externalId);
    // O canal saiu da conta Google (ou o login é outro): Regra 6.
    if (!channel) throw new ProviderAuthError('ACCOUNT_UNAVAILABLE');
    return {
      name: channel.snippet?.title || externalId,
      username: channel.snippet?.customUrl?.replace(/^@/, '') || null,
      pictureUrl:
        channel.snippet?.thumbnails?.medium?.url ?? channel.snippet?.thumbnails?.default?.url ?? null,
      scopes: scopesOf(info.scope),
      reauthAt: null,
    };
  }

  async refresh(grant: ProviderGrant): Promise<ProviderGrant> {
    if (!grant.refreshToken) throw new ProviderAuthError('TOKEN_EXPIRED');
    const response = await this.token('refresh', {
      grant_type: 'refresh_token',
      refresh_token: grant.refreshToken,
    });
    if (!response.ok) throw this.oauthError(response);
    const token = parse(tokenSchema, response.body);
    return {
      ...grant,
      accessToken: token.access_token,
      // O Google normalmente não manda refresh novo: vale o atual.
      refreshToken: token.refresh_token ?? grant.refreshToken,
      accessExpiresAt: this.after(token.expires_in),
      scopes: token.scope ? scopesOf(token.scope) : grant.scopes,
    };
  }

  private after(seconds: number) {
    return new Date(this.now().getTime() + seconds * 1000);
  }

  /**
   * Refresh recusado: `invalid_grant` é acesso revogado (ou vencido em "Testing"), Regra 6. Erro do
   * nosso app (`invalid_client`, `unauthorized_client`) é temporário, para não derrubar contas.
   */
  private oauthError(response: SocialResponse): Error {
    const error = oauthErrorSchema.safeParse(response.body).data?.error;
    if (error === 'invalid_grant') return new ProviderAuthError('TOKEN_REVOKED');
    if (error === 'invalid_scope') return new ProviderAuthError('PERMISSION_REMOVED');
    return new ProviderTemporaryError('BAD_RESPONSE');
  }

  private token(operation: string, form: Record<string, string>) {
    return socialRequest({
      provider: this.provider,
      operation,
      url: TOKEN_URL,
      method: 'POST',
      form: { client_id: this.config.clientId, client_secret: this.config.clientSecret, ...form },
    });
  }

  /** Escopos ainda concedidos (CON-05.5). O token vai no corpo, nunca na URL. */
  private async tokenInfo(grant: ProviderGrant) {
    const response = await socialRequest({
      provider: this.provider,
      operation: 'token_info',
      url: TOKEN_INFO_URL,
      method: 'POST',
      form: { access_token: grant.accessToken },
    });
    // Token recusado (`invalid_token`) pode ser só acesso vencido ou invalidado antes da hora: é
    // temporário, e a renovação seguinte decide o motivo certo (`invalid_grant` → Regra 6).
    if (!response.ok) throw new ProviderTemporaryError('BAD_RESPONSE');
    return parse(tokenInfoSchema, response.body);
  }

  /** Canais da conta Google do login. Identidade sem canal (`youtubeSignupRequired`) = nenhum. */
  private async channels(grant: ProviderGrant, operation: string) {
    const url = new URL(CHANNELS_URL);
    url.search = new URLSearchParams({ part: 'snippet', mine: 'true', maxResults: MAX_CHANNELS }).toString();
    const response = await socialRequest({
      provider: this.provider,
      operation,
      url,
      headers: { Authorization: `Bearer ${grant.accessToken}` },
      isRateLimit,
    });
    if (!response.ok) {
      if (reasonsOf(response.body).includes('youtubeSignupRequired')) return [];
      throw this.apiError(response);
    }
    return parse(channelsSchema, response.body).items;
  }

  /**
   * Erros da YouTube Data API (Regra 6): só o que a rede diz ser do acesso da pessoa vira
   * `NEEDS_REAUTH`. 401 é temporário (a renovação decide o motivo), e 403 do nosso projeto
   * (API desativada, chave inválida e afins) também, para não derrubar todas as contas.
   */
  private apiError(response: SocialResponse): Error {
    const reasons = reasonsOf(response.body);
    if (response.status === 403) {
      if (reasons.includes('insufficientPermissions')) return new ProviderAuthError('PERMISSION_REMOVED');
      if (reasons.includes('forbidden')) return new ProviderAuthError('AUTH_ERROR');
    }
    return new ProviderTemporaryError('BAD_RESPONSE');
  }
}
