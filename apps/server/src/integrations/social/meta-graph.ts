/**
 * Partes comuns dos dois provedores da Meta (Login do Facebook e Unified Login, ADR-019): chamada à
 * Graph API com `appsecret_proof`, `debug_token`, consentimento com `config_id` e Regra 6 (erro → motivo).
 */
import type { SocialAuthProvider, SocialReauthReason } from '@crmsociais/shared';
import { z } from '@crmsociais/shared';
import { appSecretProof, socialRequest, type SocialResponse } from './http';
import { ProviderAuthError, ProviderTemporaryError } from './social-provider';

export const DEFAULT_GRAPH_VERSION = 'v27.0';

export interface MetaAppConfig {
  appId: string;
  appSecret: string;
  /** Configuração do Login do Facebook para Empresas: define os escopos e o tipo de token. */
  configId: string;
  graphVersion?: string;
}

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

export type DebugTokenInfo = z.output<typeof debugSchema>['data'];

export const tokenSchema = z.object({ access_token: z.string().min(1) });

export const instagramSchema = z.object({
  id: z.string().min(1),
  username: z.string().optional(),
  name: z.string().optional(),
  profile_picture_url: z.string().optional(),
});

export const INSTAGRAM_FIELDS = 'id,username,name,profile_picture_url';

/** Cursor da próxima página, só quando a Meta indica que há mais (`paging.next`). */
export const pagingSchema = z
  .object({ cursors: z.object({ after: z.string().optional() }).optional(), next: z.string().optional() })
  .optional();

const errorSchema = z.object({
  error: z.object({
    code: z.number(),
    error_subcode: z.number().optional(),
    is_transient: z.boolean().optional(),
    // Só para os mapas de erro conferirem o campo citado (ex.: `collaborators`); nunca vão a log.
    message: z.string().optional(),
    error_user_title: z.string().optional(),
    error_user_msg: z.string().optional(),
  }),
});

/** Limite de app, usuário, Página e das cotas de negócio (80000–80014). */
const isRateLimitCode = (code: number) => [4, 17, 32, 613].includes(code) || (code >= 80000 && code <= 80014);

const metaError = (body: unknown) => errorSchema.safeParse(body).data?.error;

export type MetaError = z.output<typeof errorSchema>['error'];

/**
 * Classificação própria de uma chamada (ex.: os subcódigos 2207xxx da publicação no Instagram),
 * consultada antes da regra geral. `undefined` → regra geral.
 */
/** Vídeos de Página sobem pelo host de vídeo da Graph API. */
const HOSTS = { graph: 'graph.facebook.com', video: 'graph-video.facebook.com' } as const;
export type MetaHost = keyof typeof HOSTS;

export type MetaErrorMap = (error: MetaError) => Error | undefined;

const isRateLimit = ({ body }: SocialResponse) => {
  const error = metaError(body);
  return error !== undefined && isRateLimitCode(error.code);
};

export const reasonFor = (code: number, subcode?: number): SocialReauthReason | undefined => {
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
const classify = ({ status, body }: SocialResponse, map?: MetaErrorMap) => {
  const error = metaError(body);
  if (error) {
    const mapped = map?.(error);
    if (mapped) return mapped;
    if (error.is_transient || error.code === 1 || error.code === 2) {
      return new ProviderTemporaryError('SERVER_ERROR', `${error.code}/${error.error_subcode ?? '-'}`);
    }
    const reason = reasonFor(error.code, error.error_subcode);
    if (reason) return new ProviderAuthError(reason);
  }
  if (status === 401 || status === 403) return new ProviderAuthError('AUTH_ERROR');
  const code = error ? `${error.code}/${error.error_subcode ?? '-'}` : `http_${status}`;
  return new ProviderTemporaryError('BAD_RESPONSE', code);
};

export const parse = <T extends z.ZodType>(schema: T, body: unknown): z.output<T> => {
  const result = schema.safeParse(body);
  if (!result.success) throw new ProviderTemporaryError('BAD_RESPONSE');
  return result.data;
};

/** A Meta manda segundos desde 1970; 0 ou ausente = sem data. */
export const fromUnix = (seconds: number | undefined) => (seconds ? new Date(seconds * 1000) : null);

/** `debug_token` inválido → motivo do erro que veio junto (Regra 6). */
export const assertValid = (info: DebugTokenInfo) => {
  if (info.is_valid) return;
  const reason = info.error && reasonFor(info.error.code, info.error.subcode);
  throw new ProviderAuthError(reason ?? 'AUTH_ERROR');
};

export class MetaGraph {
  readonly version: string;

  constructor(
    private readonly provider: SocialAuthProvider,
    private readonly config: MetaAppConfig,
  ) {
    this.version = config.graphVersion ?? DEFAULT_GRAPH_VERSION;
  }

  /** Consentimento do Login do Facebook para Empresas: os escopos vêm da configuração, não de `scope`. */
  authorizeUrl(state: string, redirectUri: string, extra: Record<string, string> = {}): string {
    const url = new URL(`https://www.facebook.com/${this.version}/dialog/oauth`);
    url.search = new URLSearchParams({
      client_id: this.config.appId,
      redirect_uri: redirectUri,
      state,
      response_type: 'code',
      config_id: this.config.configId,
      ...extra,
    }).toString();
    return url.toString();
  }

  /** Troca o código pelo token do login. */
  exchangeCode(code: string, redirectUri: string) {
    return this.get('exchange_code', 'oauth/access_token', {
      ...this.app(),
      redirect_uri: redirectUri,
      code,
    }).then((body) => parse(tokenSchema, body));
  }

  app() {
    return { client_id: this.config.appId, client_secret: this.config.appSecret };
  }

  /**
   * Chamada com o token do app. Uma recusa aqui é do nosso app (segredo trocado, app suspenso),
   * nunca do acesso da pessoa: fica temporária. O token inspecionado inválido vem em `is_valid`.
   */
  async debugToken(inputToken: string): Promise<DebugTokenInfo> {
    const response = await this.request('debug_token', 'debug_token', {
      input_token: inputToken,
      access_token: `${this.config.appId}|${this.config.appSecret}`,
    });
    if (!response.ok) throw new ProviderTemporaryError('BAD_RESPONSE');
    return parse(debugSchema, response.body).data;
  }

  /** Chamada em nome de um token de usuário, Página ou usuário de sistema, com `appsecret_proof`. */
  getAs(token: string, operation: string, path: string, query: Record<string, string>, map?: MetaErrorMap) {
    return this.get(operation, path, { ...query, ...this.auth(token) }, map);
  }

  /** `POST` em nome de um token, com os parâmetros no corpo (o token não vai na URL). */
  async postAs(
    token: string,
    operation: string,
    path: string,
    form: Record<string, string>,
    map?: MetaErrorMap,
    host: MetaHost = 'graph',
    timeoutMs?: number,
  ): Promise<unknown> {
    const response = await this.request(
      operation,
      path,
      {},
      { ...form, ...this.auth(token) },
      host,
      timeoutMs,
    );
    if (!response.ok) throw classify(response, map);
    return response.body;
  }

  async get(
    operation: string,
    path: string,
    query: Record<string, string>,
    map?: MetaErrorMap,
  ): Promise<unknown> {
    const response = await this.request(operation, path, query);
    if (!response.ok) throw classify(response, map);
    return response.body;
  }

  private auth(token: string) {
    return { access_token: token, appsecret_proof: appSecretProof(token, this.config.appSecret) };
  }

  private request(
    operation: string,
    path: string,
    query: Record<string, string>,
    form?: Record<string, string>,
    host: MetaHost = 'graph',
    timeoutMs?: number,
  ) {
    const url = new URL(`https://${HOSTS[host]}/${this.version}/${path}`);
    url.search = new URLSearchParams(query).toString();
    return socialRequest({
      provider: this.provider,
      operation,
      url,
      isRateLimit,
      ...(timeoutMs ? { timeoutMs } : {}),
      ...(form ? { method: 'POST' as const, form } : {}),
    });
  }
}
