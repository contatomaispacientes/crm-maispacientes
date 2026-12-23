/**
 * Contratos do conector MCP (spec 14, seções 3.3 e 3.4): corpos do OAuth, argumentos e respostas
 * das ferramentas e a conversão de `McpPostInput` para os corpos que o composer já usa.
 *
 * Os corpos do OAuth são `z.object` (não estritos) de propósito: o RFC 7591 manda ignorar
 * metadados desconhecidos e o Claude manda campos a mais (`client_uri`, `logo_uri`, …). O que não
 * está no schema é descartado, nunca gravado. Todo o resto é `strictObject` (ADR-004).
 */
import { APPROVAL_MODES } from '../approval.js';
import { fromZonedParts } from '../date.js';
import { TAGS_PER_POST_MAX } from '../labels.js';
import {
  isAllowedMcpRedirectUri,
  MCP_BATCH_MAX,
  MCP_CALENDAR_MAX_DAYS,
  MCP_CLIENT_MAX_REDIRECTS,
  MCP_CLIENT_NAME_MAX,
  MCP_DEFAULT_CLIENT_NAME,
  MCP_ERROR_MESSAGES,
  MCP_GRANT_TYPES,
  MCP_MEDIA,
  MCP_MEDIA_BASE64_MAX_CHARS,
  MCP_OAUTH_ERROR_MESSAGES,
  MCP_SCHEDULE_LEAD_MINUTES,
  MCP_SCOPE,
  MCP_TOKEN_AUTH_METHODS,
  type McpErrorCode,
  type McpOAuthError,
} from '../mcp.js';
import { POST_FORMATS } from '../posts.js';
import { SOCIAL_ACCOUNT_STATUSES, SOCIAL_ACCOUNT_TYPES, SOCIAL_PLATFORMS } from '../social.js';
import { z } from '../zod.js';
import { safeText, UuidSchema } from './common.js';
import { TagName } from './labels.js';
import {
  type CreatePostInput,
  InstagramCollaborators,
  type TargetInputData,
  type UpdatePostInput,
} from './posts.js';

const hasNoRepeats = (values: readonly unknown[]) => new Set(values).size === values.length;
const NO_REPEATS_ERROR = { error: 'Há itens repetidos' };
const noNullByte = (value: string) => !value.includes('\u0000');
const NULL_BYTE_ERROR = { error: 'Contém um caractere inválido' };

// ---------------------------------------------------------------------------------------------
// OAuth (seção 3.3)
// ---------------------------------------------------------------------------------------------

/** Nome do cliente: sem caracteres de controle, espaços colapsados, cortado em 100 (seção 3.2). */
export function sanitizeMcpClientName(value: unknown): string {
  if (typeof value !== 'string') return MCP_DEFAULT_CLIENT_NAME;
  const clean = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length === 0 ? MCP_DEFAULT_CLIENT_NAME : clean.slice(0, MCP_CLIENT_NAME_MAX);
}

/** Registro dinâmico (RFC 7591). `redirect_uris` é conferido à parte, pelo erro próprio. */
const McpClientMetadata = z.object({
  redirect_uris: z.array(z.string().max(2_048)).min(1).max(MCP_CLIENT_MAX_REDIRECTS),
  client_name: z.unknown().optional(),
  token_endpoint_auth_method: z.enum(MCP_TOKEN_AUTH_METHODS).default('none'),
  grant_types: z.array(z.enum(MCP_GRANT_TYPES)).min(1).default(['authorization_code', 'refresh_token']),
  response_types: z.array(z.literal('code')).min(1).default(['code']),
  scope: z.string().max(200).optional(),
});

export interface McpClientRegistration {
  redirectUris: string[];
  clientName: string;
  tokenEndpointAuthMethod: (typeof MCP_TOKEN_AUTH_METHODS)[number];
  grantTypes: (typeof MCP_GRANT_TYPES)[number][];
}

export type McpOAuthFailure = { ok: false; error: McpOAuthError; error_description: string };
const oauthFailure = (error: McpOAuthError): McpOAuthFailure => ({
  ok: false,
  error,
  error_description: MCP_OAUTH_ERROR_MESSAGES[error],
});

/** Corpo de `POST /api/mcp-oauth/register` (MCP-01.2). */
export function parseMcpClientRegistration(
  body: unknown,
): { ok: true; data: McpClientRegistration } | McpOAuthFailure {
  const parsed = McpClientMetadata.safeParse(body);
  if (!parsed.success) {
    const redirectsBroken = parsed.error.issues.some((issue) => issue.path[0] === 'redirect_uris');
    return oauthFailure(redirectsBroken ? 'invalid_redirect_uri' : 'invalid_client_metadata');
  }
  const data = parsed.data;
  if (!data.redirect_uris.every(isAllowedMcpRedirectUri) || !hasNoRepeats(data.redirect_uris)) {
    return oauthFailure('invalid_redirect_uri');
  }
  if (data.scope !== undefined && !data.scope.split(' ').every((scope) => scope === MCP_SCOPE)) {
    return oauthFailure('invalid_client_metadata');
  }
  return {
    ok: true,
    data: {
      redirectUris: data.redirect_uris,
      clientName: sanitizeMcpClientName(data.client_name),
      tokenEndpointAuthMethod: data.token_endpoint_auth_method,
      grantTypes: [...new Set(data.grant_types)],
    },
  };
}

/** Resposta do registro (RFC 7591, seção 3.2.1). */
export interface McpClientRegistrationResponse {
  client_id: string;
  client_secret?: string;
  client_id_issued_at: number;
  client_secret_expires_at?: 0;
  client_name: string;
  redirect_uris: string[];
  token_endpoint_auth_method: (typeof MCP_TOKEN_AUTH_METHODS)[number];
  grant_types: (typeof MCP_GRANT_TYPES)[number][];
  response_types: ['code'];
  scope: typeof MCP_SCOPE;
}

/** Verificador e desafio PKCE (RFC 7636): 43 a 128 caracteres do alfabeto sem reserva. */
const PKCE_VALUE = z.string().regex(/^[A-Za-z0-9\-._~]{43,128}$/);
/** O desafio `S256` é o SHA-256 em base64url sem `=`: sempre 43 caracteres. */
const PKCE_S256_CHALLENGE = z.string().regex(/^[A-Za-z0-9\-_]{43}$/);
const OAuthText = (max: number) => z.string().min(1).max(max).refine(noNullByte, NULL_BYTE_ERROR);
/** Escopo pedido: vazio ou só `crm` (o servidor responde `invalid_scope` no resto). */
const ScopeParam = z
  .string()
  .max(200)
  .refine((value) => value.split(' ').every((scope) => scope === '' || scope === MCP_SCOPE), {
    error: 'Escopo desconhecido',
  });

/**
 * `GET /api/mcp-oauth/authorize` (MCP-01.4). O servidor confere antes `client_id` e
 * `redirect_uri` (erro vira página); o resto, depois (erro vira redirecionamento com `error`).
 */
export const McpAuthorizeQuery = z.object({
  response_type: z.literal('code'),
  client_id: OAuthText(200),
  redirect_uri: OAuthText(2_048),
  code_challenge: PKCE_S256_CHALLENGE,
  code_challenge_method: z.literal('S256'),
  state: OAuthText(1_024).optional(),
  scope: ScopeParam.optional(),
  /** RFC 8707: precisa ser o endereço do conector; o servidor confere. */
  resource: OAuthText(2_048).optional(),
});
export type McpAuthorizeQueryInput = z.infer<typeof McpAuthorizeQuery>;

const ClientAuth = {
  client_id: OAuthText(200),
  client_secret: OAuthText(200).optional(),
};

/** `POST /api/mcp-oauth/token` (MCP-01.4, MCP-01.5), em `application/x-www-form-urlencoded`. */
export const McpTokenBody = z.discriminatedUnion('grant_type', [
  z.object({
    grant_type: z.literal('authorization_code'),
    code: OAuthText(200),
    redirect_uri: OAuthText(2_048),
    code_verifier: PKCE_VALUE,
    resource: OAuthText(2_048).optional(),
    ...ClientAuth,
  }),
  z.object({
    grant_type: z.literal('refresh_token'),
    refresh_token: OAuthText(200),
    scope: ScopeParam.optional(),
    resource: OAuthText(2_048).optional(),
    ...ClientAuth,
  }),
]);
export type McpTokenBodyInput = z.infer<typeof McpTokenBody>;

/** Resposta do token (RFC 6749, seção 5.1). */
export interface McpTokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: typeof MCP_SCOPE;
}

/** `POST /api/mcp-oauth/revoke` (RFC 7009). */
export const McpRevokeBody = z.object({
  token: OAuthText(200),
  token_type_hint: z.enum(['access_token', 'refresh_token']).optional(),
  client_id: OAuthText(200).optional(),
  client_secret: OAuthText(200).optional(),
});
export type McpRevokeBodyInput = z.infer<typeof McpRevokeBody>;

/** `GET /api/v1/mcp/requests/:id`: dados da tela de consentimento (MCP-01.3). */
export interface McpAuthRequestView {
  id: string;
  clientName: string;
  /** Host do endereço de retorno, exibido em destaque. */
  redirectHost: string;
  /** Só retorno local: a tela mostra o aviso extra da spec do MCP. */
  loopbackOnly: boolean;
  user: { name: string; agencyRole: 'OWNER' | 'ADMIN' | 'MEMBER' };
  /** `false` para MEMBER: a tela mostra `MCP_MEMBER_FORBIDDEN_MESSAGE`. */
  canAuthorize: boolean;
}

/** `POST /api/v1/mcp/requests/:id/approve` e `/deny`. */
export interface McpAuthDecisionResponse {
  redirectUrl: string;
}

/** `GET /api/v1/mcp-authorizations` (MCP-01.7). */
export interface McpAuthorizationDto {
  id: string;
  clientName: string;
  authorizedBy: { id: string; name: string };
  createdAt: string;
  lastUsedAt: string | null;
}

// ---------------------------------------------------------------------------------------------
// Argumentos das ferramentas (seção 3.4)
// ---------------------------------------------------------------------------------------------

const SubcontaId = UuidSchema.describe('Id da sub-conta (cliente), o das instruções do projeto do Claude');
const McpText = (max: number) => z.string().max(max).refine(noNullByte, NULL_BYTE_ERROR);
const McpDate = z.iso.date().describe('Data no formato AAAA-MM-DD, no fuso da sub-conta');
const McpTime = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: 'Use o formato HH:MM (00:00 a 23:59)' })
  .describe('Hora no formato HH:MM, no fuso da sub-conta');

export const McpSubcontaArgs = z.strictObject({ subconta_id: SubcontaId });
export type McpSubcontaArgsInput = z.infer<typeof McpSubcontaArgs>;

export const McpListarSubcontasArgs = z.strictObject({});

export const McpListarMidiaArgs = z.strictObject({
  subconta_id: SubcontaId,
  busca: z
    .string()
    .trim()
    .max(100)
    .refine(noNullByte, NULL_BYTE_ERROR)
    .optional()
    .describe('Parte do nome do arquivo'),
  tipo: z.enum(['IMAGEM', 'VIDEO']).optional(),
  pagina: z.number().int().min(1).max(1_000).default(1),
});
export type McpListarMidiaArgsInput = z.infer<typeof McpListarMidiaArgs>;
/** Tipo do conector → `AssetKind`. */
export const MCP_MEDIA_KIND = Object.freeze({ IMAGEM: 'IMAGE', VIDEO: 'VIDEO' } as const);

const DAY_MS = 86_400_000;
export const McpVerCalendarioArgs = z
  .strictObject({ subconta_id: SubcontaId, de: McpDate, ate: McpDate })
  .refine((v) => v.de <= v.ate, {
    error: 'A data inicial precisa ser anterior ou igual à final',
    path: ['ate'],
  })
  .refine((v) => (Date.parse(v.ate) - Date.parse(v.de)) / DAY_MS < MCP_CALENDAR_MAX_DAYS, {
    error: `O intervalo pode ter no máximo ${MCP_CALENDAR_MAX_DAYS} dias`,
    path: ['ate'],
  });
export type McpVerCalendarioArgsInput = z.infer<typeof McpVerCalendarioArgs>;

/** Mesmo contrato do `BestTimesQuery` (LOP-01): de 1 a 25 contas. */
export const McpMelhoresHorariosArgs = z.strictObject({
  subconta_id: SubcontaId,
  contas: z.array(UuidSchema).min(1).max(25).refine(hasNoRepeats, NO_REPEATS_ERROR),
});
export type McpMelhoresHorariosArgsInput = z.infer<typeof McpMelhoresHorariosArgs>;

/** Base64 padrão ou base64url, com ou sem `=`, e sem quebras de linha. */
const BASE64 = /^[A-Za-z0-9+/_-]+={0,2}$/;

/** Bytes decodificados de um texto base64 válido (sem decodificar). */
export function base64DecodedBytes(value: string): number {
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return Math.floor((value.length * 3) / 4) - padding;
}

/** `enviar_midia` (MCP-03.0): exatamente um entre `conteudo_base64` (≤ 8 MB) e `url` (`https`). */
export const McpEnviarMidiaArgs = z
  .strictObject({
    subconta_id: SubcontaId,
    nome: safeText(1, 200).describe('Nome do arquivo, com extensão (ex.: post-dia-5.jpg)'),
    conteudo_base64: z
      .string()
      .min(4)
      .max(MCP_MEDIA_BASE64_MAX_CHARS + 2, { error: MCP_ERROR_MESSAGES.MCP_MEDIA_TOO_LARGE })
      .regex(BASE64, { error: 'Conteúdo base64 inválido' })
      .refine((value) => base64DecodedBytes(value) <= MCP_MEDIA.base64MaxBytes, {
        error: MCP_ERROR_MESSAGES.MCP_MEDIA_TOO_LARGE,
      })
      .optional()
      .describe('Arquivo em base64, até 8 MB'),
    url: z
      .url({ protocol: /^https$/, error: MCP_ERROR_MESSAGES.MCP_MEDIA_URL_NOT_ALLOWED })
      .max(2_048)
      .optional()
      .describe('Link https público do arquivo, até 100 MB'),
  })
  .refine((v) => (v.conteudo_base64 === undefined) !== (v.url === undefined), {
    error: MCP_ERROR_MESSAGES.MCP_MEDIA_SOURCE_INVALID,
    path: ['conteudo_base64'],
  });
export type McpEnviarMidiaArgsInput = z.infer<typeof McpEnviarMidiaArgs>;

/** Opções de cada rede (as mesmas de `POST_OPTIONS_SCHEMAS`, com nomes em português). */
const McpYouTubeOptions = z.strictObject({
  titulo: McpText(100).optional(),
  privacidade: z.enum(['PUBLICO', 'NAO_LISTADO', 'PRIVADO']).optional(),
  feito_para_criancas: z.boolean().optional(),
  tags: z.array(McpText(100)).max(30).optional(),
});
const McpTikTokOptions = z.strictObject({
  privacidade: z.enum(['PUBLICO', 'AMIGOS', 'SEGUIDORES', 'SO_EU']).optional(),
  permitir_comentarios: z.boolean().optional(),
  permitir_dueto: z.boolean().optional(),
  permitir_stitch: z.boolean().optional(),
  conteudo_de_marca: z.boolean().optional(),
  marca_propria: z.boolean().optional(),
});
const McpFacebookOptions = z.strictObject({ link: z.url().max(2_048).optional() });

const McpConta = z
  .strictObject({
    conta_id: UuidSchema.describe('Id da conta (de listar_contas)'),
    formato: z.enum(POST_FORMATS).describe('Formato do post nesta conta (ver regras_das_redes)'),
    legenda: McpText(65_000)
      .nullable()
      .optional()
      .describe('Legenda própria desta conta; vazio usa a legenda-base'),
    primeiro_comentario: McpText(8_000)
      .nullable()
      .optional()
      .describe('Primeiro comentário próprio desta conta'),
    youtube: McpYouTubeOptions.optional(),
    tiktok: McpTikTokOptions.optional(),
    facebook: McpFacebookOptions.optional(),
    colaboradores: InstagramCollaborators.optional().describe(
      'Só Instagram, em foto, carrossel ou reel: até 3 @ de contas convidadas para o post em colaboração (sem repetir e sem a própria conta)',
    ),
  })
  .refine(
    (v) => [v.youtube, v.tiktok, v.facebook, v.colaboradores].filter((o) => o !== undefined).length <= 1,
    { error: 'Informe as opções de uma rede só por conta', path: ['youtube'] },
  );

const McpModo = z.enum(['rascunho', 'agendar']);

/** Campos do post (seção 3.4), sem a sub-conta. */
export const mcpPostShape = {
  contas: z.array(McpConta).min(1).max(25).describe('Contas de destino, com o formato de cada uma'),
  legenda: McpText(65_000).optional().describe('Legenda-base do post'),
  primeiro_comentario: McpText(8_000).nullable().optional(),
  midia_ids: z
    .array(UuidSchema)
    .max(10)
    .refine(hasNoRepeats, NO_REPEATS_ERROR)
    .optional()
    .describe('Ids da biblioteca, na ordem'),
  categoria_id: UuidSchema.nullable().optional(),
  tags: z
    .array(TagName)
    .max(TAGS_PER_POST_MAX)
    .optional()
    .describe('Nomes das tags; as que não existem são criadas'),
  data: McpDate.optional(),
  hora: McpTime.optional(),
  modo: McpModo.default('rascunho').describe('"rascunho" (padrão) ou "agendar"'),
};

const bothOrNeither = (v: { data?: string; hora?: string }) =>
  (v.data === undefined) === (v.hora === undefined);
const scheduleHasTime = (v: { data?: string; modo: string }) => v.modo !== 'agendar' || v.data !== undefined;

export const McpPostInput = z
  .strictObject(mcpPostShape)
  .refine(bothOrNeither, { error: MCP_ERROR_MESSAGES.MCP_DATE_TIME_REQUIRED, path: ['hora'] })
  .refine(scheduleHasTime, { error: MCP_ERROR_MESSAGES.MCP_DATE_TIME_REQUIRED, path: ['data'] });
export type McpPostInputData = z.infer<typeof McpPostInput>;

export const McpCriarPostArgs = z
  .strictObject({ subconta_id: SubcontaId, ...mcpPostShape })
  .refine(bothOrNeither, { error: MCP_ERROR_MESSAGES.MCP_DATE_TIME_REQUIRED, path: ['hora'] })
  .refine(scheduleHasTime, { error: MCP_ERROR_MESSAGES.MCP_DATE_TIME_REQUIRED, path: ['data'] });
export type McpCriarPostArgsInput = z.infer<typeof McpCriarPostArgs>;

/**
 * Lote (MCP-03.4): cada item é validado sozinho pela ferramenta com `McpPostInput`, para um item
 * ruim não recusar o lote inteiro; aqui só a forma da lista.
 */
export const McpCriarPostsEmLoteArgs = z.strictObject({
  subconta_id: SubcontaId,
  posts: z.array(z.unknown()).min(1, { error: MCP_ERROR_MESSAGES.MCP_BATCH_EMPTY }).max(MCP_BATCH_MAX, {
    error: MCP_ERROR_MESSAGES.MCP_BATCH_EMPTY,
  }),
});
export type McpCriarPostsEmLoteArgsInput = z.infer<typeof McpCriarPostsEmLoteArgs>;

/** `editar_post` (MCP-03.6): só o que muda, com a versão do post. */
export const McpEditarPostArgs = z
  .strictObject({
    subconta_id: SubcontaId,
    post_id: UuidSchema,
    versao: z.number().int().positive().describe('Versão do post (de ver_calendario ou da criação)'),
    contas: mcpPostShape.contas.optional(),
    legenda: mcpPostShape.legenda,
    primeiro_comentario: mcpPostShape.primeiro_comentario,
    midia_ids: mcpPostShape.midia_ids,
    categoria_id: mcpPostShape.categoria_id,
    tags: mcpPostShape.tags,
    data: McpDate.optional(),
    hora: McpTime.optional(),
  })
  .refine(bothOrNeither, { error: MCP_ERROR_MESSAGES.MCP_DATE_TIME_REQUIRED, path: ['hora'] })
  .refine(
    (v) =>
      [v.contas, v.legenda, v.primeiro_comentario, v.midia_ids, v.categoria_id, v.tags, v.data].some(
        (field) => field !== undefined,
      ),
    { error: 'Informe ao menos um campo para alterar', path: ['versao'] },
  );
export type McpEditarPostArgsInput = z.infer<typeof McpEditarPostArgs>;

export const McpApagarPostArgs = z.strictObject({ subconta_id: SubcontaId, post_id: UuidSchema });
export type McpApagarPostArgsInput = z.infer<typeof McpApagarPostArgs>;

/** Argumentos de cada ferramenta (para o registro no servidor MCP). */
export const MCP_TOOL_ARGS = Object.freeze({
  listar_subcontas: McpListarSubcontasArgs,
  listar_contas: McpSubcontaArgs,
  listar_midia: McpListarMidiaArgs,
  listar_categorias_e_tags: McpSubcontaArgs,
  ver_calendario: McpVerCalendarioArgs,
  melhores_horarios: McpMelhoresHorariosArgs,
  enviar_midia: McpEnviarMidiaArgs,
  regras_das_redes: McpSubcontaArgs,
  criar_post: McpCriarPostArgs,
  criar_posts_em_lote: McpCriarPostsEmLoteArgs,
  editar_post: McpEditarPostArgs,
  apagar_post: McpApagarPostArgs,
});

// ---------------------------------------------------------------------------------------------
// Conversão para os corpos do composer (MCP-03.1, MCP-03.2)
// ---------------------------------------------------------------------------------------------

/** Erro de ferramenta (MCP-03.5): `isError: true` com este JSON. */
export const McpToolError = z.strictObject({
  codigo: z.string(),
  mensagem: z.string(),
  campo: z.string().optional(),
  indice: z.number().int().min(0).optional(),
});
export type McpToolErrorData = z.infer<typeof McpToolError>;

export const mcpToolError = (codigo: McpErrorCode, campo?: string, indice?: number): McpToolErrorData => ({
  codigo,
  mensagem: MCP_ERROR_MESSAGES[codigo],
  ...(campo !== undefined && { campo }),
  ...(indice !== undefined && { indice }),
});

/** Erro de validação do zod → erro de ferramenta, com o primeiro campo recusado. */
export function mcpZodError(error: z.ZodError, indice?: number): McpToolErrorData {
  const issue = error.issues[0];
  const campo = issue?.path.map(String).join('.') || undefined;
  return {
    codigo: 'VALIDATION_ERROR',
    mensagem: issue?.message ?? MCP_ERROR_MESSAGES.VALIDATION_ERROR,
    ...(campo && { campo }),
    ...(indice !== undefined && { indice }),
  };
}

/** Data e hora locais da sub-conta → instante. */
export function mcpLocalInstant(data: string, hora: string, timeZone: string): Date {
  const [year, month, day] = data.split('-').map(Number) as [number, number, number];
  const [hour, minute] = hora.split(':').map(Number) as [number, number];
  return fromZonedParts({ year, month, day, hour, minute }, timeZone);
}

/** Agendar exige o horário a pelo menos 15 min de `now` (MCP-03.2). */
export const mcpScheduleTooSoon = (at: Date, now: Date): boolean =>
  at.getTime() < now.getTime() + MCP_SCHEDULE_LEAD_MINUTES * 60_000;

const YOUTUBE_PRIVACY = { PUBLICO: 'PUBLIC', NAO_LISTADO: 'UNLISTED', PRIVADO: 'PRIVATE' } as const;
const TIKTOK_PRIVACY = {
  PUBLICO: 'PUBLIC_TO_EVERYONE',
  AMIGOS: 'MUTUAL_FOLLOW_FRIENDS',
  SEGUIDORES: 'FOLLOWER_OF_CREATOR',
  SO_EU: 'SELF_ONLY',
} as const;

type TargetOptions = TargetInputData['options'];
const defined = (value: Record<string, unknown>): TargetOptions =>
  Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as TargetOptions;

type McpContaData = z.infer<typeof McpConta>;

function toTarget(conta: McpContaData): TargetInputData {
  let options: TargetOptions = {};
  if (conta.youtube) {
    options = defined({
      title: conta.youtube.titulo,
      privacy: conta.youtube.privacidade && YOUTUBE_PRIVACY[conta.youtube.privacidade],
      madeForKids: conta.youtube.feito_para_criancas,
      tags: conta.youtube.tags,
    });
  } else if (conta.tiktok) {
    // Os padrões são os do `TikTokOptions`; o objeto vai completo como o composer manda.
    options = defined({
      privacy: conta.tiktok.privacidade && TIKTOK_PRIVACY[conta.tiktok.privacidade],
      allowComments: conta.tiktok.permitir_comentarios ?? true,
      allowDuet: conta.tiktok.permitir_dueto ?? false,
      allowStitch: conta.tiktok.permitir_stitch ?? false,
      brandContent: conta.tiktok.conteudo_de_marca ?? false,
      brandOrganic: conta.tiktok.marca_propria ?? false,
    });
  } else if (conta.facebook) {
    options = defined({ link: conta.facebook.link });
  } else if (conta.colaboradores) {
    // COL-01.5: a rede e o formato são conferidos pela validação do destino (`collaboratorIssues`).
    options = { collaborators: conta.colaboradores };
  }
  return {
    accountId: conta.conta_id,
    format: conta.formato,
    captionOverride: conta.legenda ? conta.legenda : null,
    options,
    firstCommentOverride: conta.primeiro_comentario ? conta.primeiro_comentario : null,
  };
}

export interface McpConversionContext {
  timeZone: string;
  now: Date;
}

/**
 * `McpPostInput` → `CreatePostBody` (sem `tagIds`: as tags vêm por nome e o servidor as resolve
 * depois desta conferência, para não criar tag de um post recusado). `rascunho` grava o dia e a
 * hora em `plannedAt`; `agendar` manda `schedule.at` e exige 15 min de antecedência.
 */
export function mcpPostToCreateBody(
  input: McpPostInputData,
  ctx: McpConversionContext,
): { ok: true; body: CreatePostInput; tagNames: string[] } | { ok: false; error: McpToolErrorData } {
  const at = input.data && input.hora ? mcpLocalInstant(input.data, input.hora, ctx.timeZone) : null;
  if (input.modo === 'agendar') {
    if (!at) return { ok: false, error: mcpToolError('MCP_DATE_TIME_REQUIRED', 'data') };
    if (mcpScheduleTooSoon(at, ctx.now))
      return { ok: false, error: mcpToolError('MCP_SCHEDULE_TOO_SOON', 'hora') };
  }
  const iso = at?.toISOString() ?? null;
  const body: CreatePostInput = {
    caption: input.legenda ?? '',
    firstComment: input.primeiro_comentario ? input.primeiro_comentario : null,
    plannedAt: iso,
    mediaAssetIds: input.midia_ids ?? [],
    targets: input.contas.map(toTarget),
    ...(input.modo === 'agendar' && iso && { schedule: { at: iso } }),
    ...(input.categoria_id !== undefined && { categoryId: input.categoria_id }),
  };
  return { ok: true, body, tagNames: input.tags ?? [] };
}

/**
 * `editar_post` → `UpdatePostBody` + o novo instante (`undefined` = não muda) + a marcação. Quem
 * decide entre `plannedAt` (rascunho) e reagendar (agendado, com os 15 min) é a ferramenta, pelo
 * status do post; a marcação vai pelo caminho de `PUT labels`.
 */
export function mcpEditToUpdate(
  input: McpEditarPostArgsInput,
  ctx: Pick<McpConversionContext, 'timeZone'>,
): {
  update: UpdatePostInput;
  at: Date | undefined;
  categoryId: string | null | undefined;
  tagNames: string[] | undefined;
} {
  const update: UpdatePostInput = {
    version: input.versao,
    ...(input.legenda !== undefined && { caption: input.legenda }),
    ...(input.primeiro_comentario !== undefined && {
      firstComment: input.primeiro_comentario ? input.primeiro_comentario : null,
    }),
    ...(input.midia_ids !== undefined && { mediaAssetIds: input.midia_ids }),
    ...(input.contas !== undefined && { targets: input.contas.map(toTarget) }),
  };
  return {
    update,
    at: input.data && input.hora ? mcpLocalInstant(input.data, input.hora, ctx.timeZone) : undefined,
    categoryId: input.categoria_id,
    tagNames: input.tags,
  };
}

// ---------------------------------------------------------------------------------------------
// Respostas das ferramentas (seção 3.4)
// ---------------------------------------------------------------------------------------------

const Platform = z.enum(SOCIAL_PLATFORMS);
const Iso = z.string();

export const McpSubcontaOut = z.strictObject({
  id: z.string(),
  nome: z.string(),
  fuso: z.string(),
  modo_aprovacao: z.enum(APPROVAL_MODES),
  redes_conectadas: z.array(Platform),
});
export const McpListarSubcontasOut = z.strictObject({ subcontas: z.array(McpSubcontaOut) });

export const McpContaOut = z.strictObject({
  id: z.string(),
  rede: Platform,
  tipo: z.enum(SOCIAL_ACCOUNT_TYPES),
  nome: z.string(),
  usuario: z.string().nullable(),
  status: z.enum(SOCIAL_ACCOUNT_STATUSES),
  pode_receber_posts: z.boolean(),
});
export const McpListarContasOut = z.strictObject({ contas: z.array(McpContaOut) });

export const McpMidiaOut = z.strictObject({
  id: z.string(),
  nome: z.string(),
  tipo: z.enum(['IMAGEM', 'VIDEO']),
  mime: z.string(),
  largura: z.number().nullable(),
  altura: z.number().nullable(),
  duracao_s: z.number().nullable(),
  tamanho_bytes: z.number(),
  criada_em: Iso,
});
export const McpListarMidiaOut = z.strictObject({
  midias: z.array(McpMidiaOut),
  pagina: z.number(),
  total: z.number(),
  tem_mais: z.boolean(),
});

export const McpCategoriasTagsOut = z.strictObject({
  categorias: z.array(z.strictObject({ id: z.string(), nome: z.string(), cor: z.string() })),
  tags: z.array(z.strictObject({ id: z.string(), nome: z.string() })),
});

export const McpCalendarioItemOut = z.strictObject({
  id: z.string(),
  versao: z.number(),
  data: z.string(),
  hora: z.string(),
  agendado: z.boolean(),
  redes: z.array(Platform),
  status: z.string(),
  aprovacao: z.string(),
  legenda_inicio: z.string(),
  categoria: z.string().nullable(),
  tags: z.array(z.string()),
  link: z.string(),
});
export const McpVerCalendarioOut = z.strictObject({
  fuso: z.string(),
  posts: z.array(McpCalendarioItemOut),
  truncado: z.boolean(),
});

export const McpMelhoresHorariosOut = z.strictObject({
  fuso: z.string(),
  horarios: z.array(z.strictObject({ data: z.string(), hora: z.string(), instante: Iso })),
  base: z.array(
    z.strictObject({ conta_id: z.string(), fonte: z.enum(['HISTORICO', 'PADRAO']), posts: z.number() }),
  ),
});

export const McpMidiaEnviadaOut = z.strictObject({
  midia_id: z.string(),
  nome: z.string(),
  tipo: z.enum(['IMAGEM', 'VIDEO']),
  largura: z.number().nullable(),
  altura: z.number().nullable(),
  duracao_s: z.number().nullable(),
  tamanho_bytes: z.number(),
});

export const McpPostOut = z.strictObject({
  post_id: z.string(),
  versao: z.number(),
  status: z.string(),
  aprovacao: z.string(),
  data: z.string().nullable(),
  hora: z.string().nullable(),
  link: z.string(),
});
export const McpLoteOut = z.strictObject({
  criados: z.array(McpPostOut.extend({ indice: z.number() })),
  recusados: z.array(McpToolError),
});
export const McpApagarPostOut = z.strictObject({ post_id: z.string(), apagado: z.literal(true) });

export type McpSubcontaOutData = z.infer<typeof McpSubcontaOut>;
export type McpContaOutData = z.infer<typeof McpContaOut>;
export type McpMidiaOutData = z.infer<typeof McpMidiaOut>;
export type McpCalendarioItemOutData = z.infer<typeof McpCalendarioItemOut>;
export type McpPostOutData = z.infer<typeof McpPostOut>;
export type McpLoteOutData = z.infer<typeof McpLoteOut>;
