/**
 * Login do Facebook (Páginas e Instagram vinculado), design da spec 01: tabela de escopos e
 * validade, Regra 4 (elegibilidade) e Regra 6 (erro → motivo). Não renova nem revoga (ADR-017).
 */
import { REQUIRED_SCOPES, z, type SocialReauthReason } from '@crmsociais/shared';
import { appSecretProof, socialRequest, type SocialResponse } from './http';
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

export const DEFAULT_GRAPH_VERSION = 'v27.0';

/** Teto da paginação de `/me/accounts`: 100 Páginas por pedido. */
const MAX_ACCOUNT_PAGES = 10;

const PAGE_FIELDS = 'id,name,picture';
const INSTAGRAM_FIELDS = 'id,username,name,profile_picture_url';
const ACCOUNTS_FIELDS = `${PAGE_FIELDS},tasks,access_token,instagram_business_account{${INSTAGRAM_FIELDS}}`;
const CANNOT_PUBLISH = 'Você precisa poder publicar nesta Página';

const tokenSchema = z.object({ access_token: z.string().min(1) });

const debugSchema = z.object({
  data: z.object({
    is_valid: z.boolean(),
    user_id: z.string().optional(),
    scopes: z.array(z.string()).default([]),
    expires_at: z.number().optional(),
    data_access_expires_at: z.number().optional(),
    error: z.object({ code: z.number(), subcode: z.number().optional() }).optional(),
  }),
});

const pictureSchema = z.object({ data: z.object({ url: z.string().optional() }) }).optional();

const instagramSchema = z.object({
  id: z.string().min(1),
  username: z.string().optional(),
  name: z.string().optional(),
  profile_picture_url: z.string().optional(),
});

const pageSchema = z.object({ id: z.string().min(1), name: z.string(), picture: pictureSchema });

const accountsSchema = z.object({
  data: z.array(
    pageSchema.extend({
      tasks: z.array(z.string()).default([]),
      access_token: z.string().optional(),
      instagram_business_account: instagramSchema.optional(),
    }),
  ),
  paging: z
    .object({ cursors: z.object({ after: z.string().optional() }).optional(), next: z.string().optional() })
    .optional(),
});

const errorSchema = z.object({
  error: z.object({
    code: z.number(),
    error_subcode: z.number().optional(),
    is_transient: z.boolean().optional(),
  }),
});

/** Limite de app, usuário, Página e das cotas de negócio (80000–80014). */
const isRateLimitCode = (code: number) => [4, 17, 32, 613].includes(code) || (code >= 80000 && code <= 80014);

const metaError = (body: unknown) => errorSchema.safeParse(body).data?.error;

const isRateLimit = ({ body }: SocialResponse) => {
  const error = metaError(body);
  return error !== undefined && isRateLimitCode(error.code);
};

const reasonFor = (code: number, subcode?: number): SocialReauthReason | undefined => {
  if (code === 190) {
    if (subcode === 460) return 'PASSWORD_CHANGED';
    if (subcode === 458) return 'TOKEN_REVOKED';
    if (subcode === 463) return 'TOKEN_EXPIRED';
    return 'AUTH_ERROR';
  }
  if (code === 10 || code === 200) return 'PERMISSION_REMOVED';
  if (code === 100 && subcode === 33) return 'ACCOUNT_UNAVAILABLE';
  return undefined;
};

/**
 * Só vira `NEEDS_REAUTH` o que a rede diz ser do acesso. O resto (parâmetro recusado, falha
 * interna) é temporário, para um erro nosso não derrubar contas (CON-05.2).
 */
const classify = ({ status, body }: SocialResponse) => {
  const error = metaError(body);
  if (error) {
    if (error.is_transient || error.code === 1 || error.code === 2) {
      return new ProviderTemporaryError('SERVER_ERROR');
    }
    const reason = reasonFor(error.code, error.error_subcode);
    if (reason) return new ProviderAuthError(reason);
  }
  if (status === 401 || status === 403) return new ProviderAuthError('AUTH_ERROR');
  return new ProviderTemporaryError('BAD_RESPONSE');
};

const parse = <T extends z.ZodType>(schema: T, body: unknown): z.output<T> => {
  const result = schema.safeParse(body);
  if (!result.success) throw new ProviderTemporaryError('BAD_RESPONSE');
  return result.data;
};

/** A Meta manda segundos desde 1970; 0 ou ausente = sem data. */
const fromUnix = (seconds: number | undefined) => (seconds ? new Date(seconds * 1000) : null);

export interface MetaFacebookConfig {
  appId: string;
  appSecret: string;
  graphVersion?: string;
}

export class MetaFacebookProvider implements SocialProvider {
  readonly provider = 'META_FACEBOOK';
  readonly usesPkce = false;
  private readonly version: string;

  constructor(private readonly config: MetaFacebookConfig) {
    this.version = config.graphVersion ?? DEFAULT_GRAPH_VERSION;
  }

  authorizeUrl({ state, redirectUri }: AuthorizeInput): string {
    const url = new URL(`https://www.facebook.com/${this.version}/dialog/oauth`);
    url.search = new URLSearchParams({
      client_id: this.config.appId,
      redirect_uri: redirectUri,
      state,
      response_type: 'code',
      scope: REQUIRED_SCOPES.META_FACEBOOK.join(','),
    }).toString();
    return url.toString();
  }

  async exchangeCode({ code, redirectUri }: ExchangeInput): Promise<ProviderGrant> {
    const app = { client_id: this.config.appId, client_secret: this.config.appSecret };
    const short = parse(
      tokenSchema,
      await this.get('exchange_code', 'oauth/access_token', { ...app, redirect_uri: redirectUri, code }),
    );
    const long = parse(
      tokenSchema,
      await this.get('long_lived_token', 'oauth/access_token', {
        ...app,
        grant_type: 'fb_exchange_token',
        fb_exchange_token: short.access_token,
      }),
    );
    const info = await this.debugToken(long.access_token);
    if (!info.user_id) throw new ProviderTemporaryError('BAD_RESPONSE');
    return {
      externalUserId: info.user_id,
      accessToken: long.access_token,
      refreshToken: null,
      accessExpiresAt: fromUnix(info.expires_at),
      refreshExpiresAt: null,
      reauthAt: fromUnix(info.data_access_expires_at),
      scopes: info.scopes,
    };
  }

  async listCandidates(grant: ProviderGrant): Promise<AccountCandidate[]> {
    const candidates: AccountCandidate[] = [];
    let after: string | undefined;
    for (let page = 0; page < MAX_ACCOUNT_PAGES; page++) {
      // Segue o cursor, e não `paging.next`: a URL pronta viria da resposta e levaria o token.
      const { data, paging } = parse(
        accountsSchema,
        await this.getAs(grant.accessToken, 'list_accounts', 'me/accounts', {
          fields: ACCOUNTS_FIELDS,
          limit: '100',
          ...(after && { after }),
        }),
      );
      for (const item of data) {
        const accessToken = item.access_token ?? null;
        const canPublish = accessToken !== null && item.tasks.includes('CREATE_CONTENT');
        candidates.push({
          platform: 'FACEBOOK',
          type: 'FACEBOOK_PAGE',
          externalId: item.id,
          name: item.name,
          username: null,
          pictureUrl: item.picture?.data.url ?? null,
          accessToken,
          ineligibleReason: canPublish ? null : CANNOT_PUBLISH,
        });
        const instagram = item.instagram_business_account;
        if (instagram) {
          candidates.push({
            platform: 'INSTAGRAM',
            type: 'INSTAGRAM_BUSINESS',
            externalId: instagram.id,
            name: instagram.name || instagram.username || item.name,
            username: instagram.username ?? null,
            pictureUrl: instagram.profile_picture_url ?? null,
            accessToken,
            // O Instagram vinculado publica com o token da Página: sem token, não há como.
            ineligibleReason: accessToken === null ? CANNOT_PUBLISH : null,
          });
        }
      }
      after = paging?.next ? paging.cursors?.after : undefined;
      if (!after) break;
    }
    return candidates;
  }

  async checkAccount({
    grant,
    platform,
    externalId,
    accountToken,
  }: CheckAccountInput): Promise<AccountSnapshot> {
    // O token da Página não vence; o do usuário vence em ~60 dias e não diz nada sobre a conta.
    const token = accountToken ?? grant.accessToken;
    const info = await this.debugToken(token);
    if (!info.is_valid) {
      const reason = info.error && reasonFor(info.error.code, info.error.subcode);
      throw new ProviderAuthError(reason ?? 'AUTH_ERROR');
    }
    const body = await this.getAs(token, 'check_account', encodeURIComponent(externalId), {
      fields: platform === 'INSTAGRAM' ? INSTAGRAM_FIELDS : PAGE_FIELDS,
    });
    const base = { scopes: info.scopes, reauthAt: fromUnix(info.data_access_expires_at) };
    if (platform === 'INSTAGRAM') {
      const instagram = parse(instagramSchema, body);
      return {
        ...base,
        name: instagram.name || instagram.username || externalId,
        username: instagram.username ?? null,
        pictureUrl: instagram.profile_picture_url ?? null,
      };
    }
    const page = parse(pageSchema, body);
    return { ...base, name: page.name, username: null, pictureUrl: page.picture?.data.url ?? null };
  }

  /**
   * Chamada com o token do app. Uma recusa aqui é do nosso app (segredo trocado, app suspenso),
   * nunca do acesso da pessoa: fica temporária. O token inspecionado inválido vem em `is_valid`.
   */
  private async debugToken(inputToken: string) {
    const response = await this.request('debug_token', 'debug_token', {
      input_token: inputToken,
      access_token: `${this.config.appId}|${this.config.appSecret}`,
    });
    if (!response.ok) throw new ProviderTemporaryError('BAD_RESPONSE');
    return parse(debugSchema, response.body).data;
  }

  /** Chamada em nome de um token de usuário ou Página, com `appsecret_proof`. */
  private getAs(token: string, operation: string, path: string, query: Record<string, string>) {
    return this.get(operation, path, {
      ...query,
      access_token: token,
      appsecret_proof: appSecretProof(token, this.config.appSecret),
    });
  }

  private async get(operation: string, path: string, query: Record<string, string>): Promise<unknown> {
    const response = await this.request(operation, path, query);
    if (!response.ok) throw classify(response);
    return response.body;
  }

  private request(operation: string, path: string, query: Record<string, string>) {
    const url = new URL(`https://graph.facebook.com/${this.version}/${path}`);
    url.search = new URLSearchParams(query).toString();
    return socialRequest({ provider: this.provider, operation, url, isRateLimit });
  }
}
