/**
 * Conector MCP para o Claude (spec 14, seções 3.2 a 3.4; ADR-030): constantes do OAuth, lista
 * permitida de `redirect_uri`, ferramentas, permissões, limites, erros e o texto das
 * "Instruções para o Claude". Os schemas de entrada e saída ficam em `schemas/mcp.ts`.
 */
import { APPROVAL_MODE_LABELS, type ApprovalMode, type ApprovalStatus } from './approval.js';
import { COLLAB_FORMATS, COLLAB_MAX } from './collab.js';
import { MB } from './media-limits.js';
import type { Permission } from './permissions.js';
import { COMMENT_RULES, POST_RULES, type TextCount } from './post-rules.js';
import type { PostFormat } from './posts.js';
import { PLATFORM_LABELS, SOCIAL_PLATFORMS, type SocialPlatform } from './social.js';

// ---------------------------------------------------------------------------------------------
// OAuth (MCP-01)
// ---------------------------------------------------------------------------------------------

/** Único escopo do conector (seção 3.3). */
export const MCP_SCOPE = 'crm';
export const MCP_SCOPES = [MCP_SCOPE] as const;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Validades (MCP-01.4, MCP-01.5) e o pedido de autorização guardado no Redis (seção 3.3). */
export const MCP_TTL = Object.freeze({
  authCodeMs: 10 * MINUTE_MS,
  accessTokenMs: HOUR_MS,
  refreshTokenMs: 30 * DAY_MS,
  authRequestMs: 10 * MINUTE_MS,
});

/** `last_used_at` da autorização é gravado no máximo uma vez por minuto (seção 3.3). */
export const MCP_LAST_USED_THROTTLE_MS = MINUTE_MS;

/** Prefixos dos tokens opacos (32 bytes aleatórios em base64url depois do prefixo). */
export const MCP_TOKEN_PREFIX = Object.freeze({ ACCESS: 'crm_mcp_', REFRESH: 'crm_mcpr_' });
export const MCP_TOKEN_KINDS = ['ACCESS', 'REFRESH'] as const;
export type McpTokenKind = (typeof MCP_TOKEN_KINDS)[number];

export const MCP_TOKEN_AUTH_METHODS = ['none', 'client_secret_post'] as const;
export type McpTokenAuthMethod = (typeof MCP_TOKEN_AUTH_METHODS)[number];
export const MCP_GRANT_TYPES = ['authorization_code', 'refresh_token'] as const;
export type McpGrantType = (typeof MCP_GRANT_TYPES)[number];

/** Clientes registrados: até 5 endereços de retorno e nome de 1 a 100 caracteres (seção 3.2). */
export const MCP_CLIENT_MAX_REDIRECTS = 5;
export const MCP_CLIENT_NAME_MAX = 100;
export const MCP_DEFAULT_CLIENT_NAME = 'Cliente MCP';
/** Clientes sem autorização são apagados depois de 7 dias (seção 3.2). */
export const MCP_ORPHAN_CLIENT_DAYS = 7;
export const MCP_REDIRECT_URI_MAX = 2_048;

/**
 * Endereços de retorno dos apps hospedados do Claude (claude.ai na web, Desktop, celular e Cowork).
 * A documentação de conectores (conferida em 21/12/2026) cita só o de claude.ai; o de claude.com
 * fica na lista pela spec, para a migração de domínio.
 */
export const MCP_ALLOWED_REDIRECTS = Object.freeze([
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
] as const);
/** Retorno local (RFC 8252) do Claude Code: `http`, estes hosts, qualquer porta e caminho. */
export const MCP_LOOPBACK_HOSTS = Object.freeze(['localhost', '127.0.0.1'] as const);

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** O texto já está na forma canônica do `URL` (sem `..`, `\`, maiúsculas no host, etc.). */
function isCanonical(raw: string, url: URL): boolean {
  return url.href === raw || (url.pathname === '/' && !url.search && url.href === `${raw}/`);
}

function isLoopback(url: URL): boolean {
  return url.protocol === 'http:' && (MCP_LOOPBACK_HOSTS as readonly string[]).includes(url.hostname);
}

/**
 * `redirect_uri` aceito no registro e no `authorize` (MCP-01.2): exatamente um dos de
 * `MCP_ALLOWED_REDIRECTS`, ou `http://localhost`/`http://127.0.0.1` com qualquer porta e caminho.
 * Recusa userinfo, fragmento, outros esquemas, hosts parecidos e formas não canônicas.
 */
export function isAllowedMcpRedirectUri(raw: string): boolean {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MCP_REDIRECT_URI_MAX) return false;
  if (/[\s\\]/.test(raw)) return false;
  const url = parseUrl(raw);
  if (!url || url.username || url.password || url.hash || raw.includes('#')) return false;
  if (!isCanonical(raw, url)) return false;
  if ((MCP_ALLOWED_REDIRECTS as readonly string[]).includes(raw)) return true;
  return isLoopback(url);
}

/**
 * O `redirect_uri` do pedido casa com um registrado (MCP-01.4): igual, ou — no retorno local —
 * igual a menos da porta (RFC 8252, seção 7.3; o Claude Code abre uma porta nova a cada sessão).
 * Entre o `authorize` e o `token` a comparação é sempre exata.
 */
export function mcpRedirectUriMatches(requested: string, registered: string): boolean {
  if (!isAllowedMcpRedirectUri(requested) || !isAllowedMcpRedirectUri(registered)) return false;
  if (requested === registered) return true;
  const a = new URL(requested);
  const b = new URL(registered);
  return (
    isLoopback(a) &&
    isLoopback(b) &&
    a.hostname === b.hostname &&
    a.pathname === b.pathname &&
    a.search === b.search
  );
}

/** Host exibido na tela de consentimento e aviso quando só há retorno local (spec do MCP). */
export function mcpRedirectSummary(redirectUris: readonly string[]): {
  hosts: string[];
  loopbackOnly: boolean;
} {
  const urls = redirectUris.map(parseUrl).filter((url): url is URL => url !== null);
  return {
    hosts: [...new Set(urls.map((url) => url.host))],
    loopbackOnly: urls.length > 0 && urls.every(isLoopback),
  };
}

/** Erros do OAuth (RFC 6749, 7591, 7009 e 8707), no formato `error` das respostas. */
export const MCP_OAUTH_ERRORS = [
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'unsupported_grant_type',
  'unsupported_response_type',
  'invalid_scope',
  'invalid_target',
  'access_denied',
  'invalid_redirect_uri',
  'invalid_client_metadata',
  'server_error',
] as const;
export type McpOAuthError = (typeof MCP_OAUTH_ERRORS)[number];

/** `error_description` em pt-BR (aparece na página de erro do `authorize`). */
export const MCP_OAUTH_ERROR_MESSAGES: Readonly<Record<McpOAuthError, string>> = Object.freeze({
  invalid_request: 'O pedido de conexão está incompleto ou inválido.',
  invalid_client: 'Este cliente não está registrado no CRM.',
  invalid_grant: 'O código ou o token não vale mais. Conecte o Claude de novo.',
  unauthorized_client: 'Este cliente não pode usar este tipo de pedido.',
  unsupported_grant_type: 'Tipo de pedido de token não suportado.',
  unsupported_response_type: 'Só o fluxo com código de autorização é aceito.',
  invalid_scope: 'O escopo pedido não existe. Use "crm".',
  invalid_target: 'O recurso pedido não é o conector deste CRM.',
  access_denied: 'A conexão foi cancelada.',
  invalid_redirect_uri: 'O endereço de retorno não é do Claude nem local.',
  invalid_client_metadata: 'Os dados de registro do cliente são inválidos.',
  server_error: 'Erro inesperado. Tente de novo.',
});

/** Tela de consentimento (MCP-01.3, seção 3.6). */
export const MCP_MEMBER_FORBIDDEN_MESSAGE = 'Só o dono ou um administrador da agência pode conectar o Claude';
export const MCP_CONSENT_CAN = Object.freeze([
  'Ver as sub-contas, as contas conectadas, a mídia, as categorias e tags, o calendário e os melhores horários',
  'Enviar imagens e vídeos para a biblioteca de mídia',
  'Criar, editar e apagar rascunhos e posts agendados',
]);
export const MCP_CONSENT_CANNOT = Object.freeze([
  'Aprovar posts ou enviá-los para o cliente aprovar',
  'Publicar na hora',
  'Mexer em conexões, usuários, configurações, filas, séries e relatórios',
]);

// ---------------------------------------------------------------------------------------------
// Ferramentas (seção 3.4) e permissões (MCP-05.2)
// ---------------------------------------------------------------------------------------------

export const MCP_TOOL_NAMES = [
  'listar_subcontas',
  'listar_contas',
  'listar_midia',
  'listar_categorias_e_tags',
  'ver_calendario',
  'melhores_horarios',
  'enviar_midia',
  'regras_das_redes',
  'criar_post',
  'criar_posts_em_lote',
  'editar_post',
  'apagar_post',
] as const;
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

/** O teto do conector em qualquer sub-conta (MCP-05.2). `POSTS_PUBLISH` só para agendar. */
export const MCP_PERMISSIONS = Object.freeze([
  'LOCATION_VIEW',
  'SOCIAL_ACCOUNTS_VIEW',
  'MEDIA_VIEW',
  'MEDIA_UPLOAD',
  'POSTS_VIEW',
  'POSTS_EDIT',
  'POSTS_PUBLISH',
  'METRICS_VIEW',
] as const satisfies readonly Permission[]);
export type McpPermission = (typeof MCP_PERMISSIONS)[number];

export const mcpAllows = (permission: Permission): boolean =>
  (MCP_PERMISSIONS as readonly Permission[]).includes(permission);

/** Ferramentas só de leitura (anotação `readOnlyHint`) e a destrutiva (`destructiveHint`). */
export const MCP_READ_ONLY_TOOLS: readonly McpToolName[] = Object.freeze([
  'listar_subcontas',
  'listar_contas',
  'listar_midia',
  'listar_categorias_e_tags',
  'ver_calendario',
  'melhores_horarios',
  'regras_das_redes',
]);
export const MCP_DESTRUCTIVE_TOOLS: readonly McpToolName[] = Object.freeze(['apagar_post']);

/**
 * Permissão base de cada ferramenta (seção 3.4). Agendar (ou mexer num post agendado) pede também
 * `POSTS_PUBLISH`; quem confere é a ferramenta, pelo `modo` e pelo status do post.
 */
export const MCP_TOOL_PERMISSIONS: Readonly<Record<McpToolName, McpPermission | null>> = Object.freeze({
  listar_subcontas: null,
  listar_contas: 'SOCIAL_ACCOUNTS_VIEW',
  listar_midia: 'MEDIA_VIEW',
  listar_categorias_e_tags: 'POSTS_VIEW',
  ver_calendario: 'POSTS_VIEW',
  melhores_horarios: 'METRICS_VIEW',
  enviar_midia: 'MEDIA_UPLOAD',
  regras_das_redes: 'SOCIAL_ACCOUNTS_VIEW',
  criar_post: 'POSTS_EDIT',
  criar_posts_em_lote: 'POSTS_EDIT',
  editar_post: 'POSTS_EDIT',
  apagar_post: 'POSTS_EDIT',
});
export const MCP_SCHEDULE_PERMISSION: McpPermission = 'POSTS_PUBLISH';

/** Agendar pelo conector exige ao menos 15 min de antecedência (MCP-03.2). */
export const MCP_SCHEDULE_LEAD_MINUTES = 15;
/** Lote de 1 a 31 posts (MCP-03.4). */
export const MCP_BATCH_MAX = 31;
/** `ver_calendario`: no máximo 62 dias (MCP-02.5). */
export const MCP_CALENDAR_MAX_DAYS = 62;
/** Itens por página de `listar_midia` (MCP-02.3). */
export const MCP_MEDIA_PAGE_SIZE = 50;

/** `enviar_midia` (MCP-03.0, seção 3.4). */
export const MCP_MEDIA = Object.freeze({
  base64MaxBytes: 8 * MB,
  urlMaxBytes: 100 * MB,
  fetchTimeoutMs: 60_000,
  maxRedirects: 3,
  /** Downloads e decodificações ao mesmo tempo, por processo da api (memória). */
  maxConcurrent: 2,
  /** Espera máxima na fila por uma vaga; depois, `MCP_MEDIA_BUSY`. */
  queueWaitMs: 30_000,
  /** Só imagem e vídeo pelo conector (MCP-03.0). */
  kinds: ['IMAGE', 'VIDEO'] as const,
});
/** Tamanho máximo do texto base64 de `MCP_MEDIA.base64MaxBytes` bytes (com `=` de preenchimento). */
export const MCP_MEDIA_BASE64_MAX_CHARS = Math.ceil(MCP_MEDIA.base64MaxBytes / 3) * 4;

/** Link do post no CRM, para o Claude mostrar à pessoa (seção 3.4). */
export function mcpPostUrl(appUrl: string, locationId: string, postId: string): string {
  return `${appUrl.replace(/\/+$/, '')}/l/${locationId}/posts/${postId}`;
}

/** Endereço do conector, para as instruções e a tela de Integrações (seção 3.1). */
export function mcpConnectorUrl(appUrl: string): string {
  return `${appUrl.replace(/\/+$/, '')}/api/mcp`;
}

// ---------------------------------------------------------------------------------------------
// Erros das ferramentas (MCP-03.5)
// ---------------------------------------------------------------------------------------------

/**
 * Códigos próprios do conector. Os erros de domínio que já existem (`POST_VALIDATION_FAILED`,
 * `POST_NOT_FOUND`, `ASSET_NOT_FOUND`, `SCHEDULE_TOO_FAR`, …) passam com o código e a mensagem
 * deles; estes cobrem o que só o conector recusa.
 */
export const MCP_ERROR_CODES = [
  'LOCATION_NOT_FOUND',
  'VALIDATION_ERROR',
  'FORBIDDEN',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
  'MCP_SCHEDULE_TOO_SOON',
  'MCP_DATE_TIME_REQUIRED',
  'MCP_POST_NOT_EDITABLE',
  'MCP_POST_NOT_DELETABLE',
  'MCP_POST_IN_CLIENT_APPROVAL',
  'MCP_MEDIA_SOURCE_INVALID',
  'MCP_MEDIA_URL_NOT_ALLOWED',
  'MCP_MEDIA_TOO_LARGE',
  'MCP_MEDIA_TIMEOUT',
  'MCP_MEDIA_DOWNLOAD_FAILED',
  'MCP_MEDIA_TYPE_NOT_ALLOWED',
  'MCP_MEDIA_TYPE_MISMATCH',
  'MCP_MEDIA_BUSY',
  'MCP_BATCH_EMPTY',
] as const;
export type McpErrorCode = (typeof MCP_ERROR_CODES)[number];

export const MCP_ERROR_MESSAGES: Readonly<Record<McpErrorCode, string>> = Object.freeze({
  LOCATION_NOT_FOUND: 'Sub-conta não encontrada. Use o id da sub-conta das instruções do projeto.',
  VALIDATION_ERROR: 'Algum argumento está inválido. Confira o campo indicado.',
  FORBIDDEN: 'O conector não pode fazer isso. Peça a alguém da equipe para fazer no CRM.',
  RATE_LIMITED: 'Muitas chamadas em pouco tempo. Aguarde um pouco e tente de novo.',
  INTERNAL_ERROR: 'Erro inesperado no CRM. Tente de novo em instantes.',
  MCP_SCHEDULE_TOO_SOON: `Para agendar, escolha um horário a pelo menos ${MCP_SCHEDULE_LEAD_MINUTES} minutos daqui (no fuso da sub-conta).`,
  MCP_DATE_TIME_REQUIRED: 'Informe a data e a hora juntas (para agendar, as duas são obrigatórias).',
  MCP_POST_NOT_EDITABLE: 'Só dá para editar rascunho ou post agendado que ainda não saiu.',
  MCP_POST_NOT_DELETABLE: 'Só dá para apagar rascunho ou post agendado que ainda não saiu.',
  MCP_POST_IN_CLIENT_APPROVAL:
    'Este post já está com o cliente para aprovação ou foi aprovado por ele. Edite pelo CRM.',
  MCP_MEDIA_SOURCE_INVALID: 'Envie a mídia por conteudo_base64 ou por url, exatamente um dos dois.',
  MCP_MEDIA_URL_NOT_ALLOWED:
    'O link precisa ser https público. Endereços internos ou privados são recusados.',
  MCP_MEDIA_TOO_LARGE: 'O arquivo passa do tamanho aceito (8 MB em base64, 100 MB por link).',
  MCP_MEDIA_TIMEOUT: 'O download da mídia passou de 60 segundos.',
  MCP_MEDIA_DOWNLOAD_FAILED: 'Não foi possível baixar a mídia do link.',
  MCP_MEDIA_TYPE_NOT_ALLOWED: 'Só são aceitas imagens JPEG, PNG ou WebP e vídeos MP4 ou MOV.',
  MCP_MEDIA_TYPE_MISMATCH: 'O conteúdo do arquivo não é do tipo informado.',
  MCP_MEDIA_BUSY: 'Outra mídia está sendo enviada. Tente de novo em instantes.',
  MCP_BATCH_EMPTY: `Envie de 1 a ${MCP_BATCH_MAX} posts no lote.`,
});

/**
 * MCP-03.6, MCP-03.7: o conector não edita nem apaga post que já está com o cliente
 * (`PENDING_CLIENT`) ou aprovado (`APPROVED`) numa sub-conta cujo modo envolve o cliente. Editar
 * aplicaria o `RESET` da spec 08 (no modo `CLIENT`, de volta ao link do cliente sem a equipe
 * mandar) ou mudaria o que o cliente está vendo. No modo `INTERNAL` o aprovado editado volta a
 * `PENDING_INTERNAL` (MCP-03.3) e não é recusado.
 */
export function mcpPostInClientApproval(mode: ApprovalMode, status: ApprovalStatus): boolean {
  return (
    (mode === 'CLIENT' || mode === 'INTERNAL_AND_CLIENT') &&
    (status === 'PENDING_CLIENT' || status === 'APPROVED')
  );
}

// ---------------------------------------------------------------------------------------------
// Regras das redes (MCP-02.7) e instruções (MCP-04.1)
// ---------------------------------------------------------------------------------------------

export interface McpFormatRules {
  formato: PostFormat;
  legenda: { maximo: number; contagem: TextCount; obrigatoria: boolean; hashtags?: number; mencoes?: number };
  midia: {
    minimo: number;
    maximo: number;
    tipos: Array<{
      tipo: 'IMAGE' | 'VIDEO';
      mimes: string[];
      tamanho_maximo_bytes: number;
      duracao_minima_s?: number;
      duracao_maxima_s?: number;
    }>;
    proporcao?: { minima: number; maxima: number; so_a_primeira: boolean };
  };
  limite_diario?: number;
}

export interface McpNetworkRules {
  rede: SocialPlatform;
  nome: string;
  formatos: McpFormatRules[];
  primeiro_comentario: { maximo: number; hashtags?: number; mencoes?: number } | null;
  /** Posts em colaboração (COL-01.5): só nas redes que aceitam. */
  colaboradores?: { maximo: number; formatos: PostFormat[]; regra: string };
}

/** Regra dos colaboradores em pt-BR (COL-01.5). */
export const MCP_COLLAB_RULE =
  'Informe "colaboradores" na conta do Instagram com até 3 nomes de usuário (@), sem repetir e sem o @ da própria conta. Só vale em foto, carrossel e reel. Cada conta convidada recebe um convite no Instagram, e o post só aparece no perfil dela depois que ela aceitar.';

const round = (value: number) => Math.round(value * 1000) / 1000;

/** Os limites da validação de cada rede, lidos de `POST_RULES` e `COMMENT_RULES` (MCP-02.7). */
export function mcpNetworkRules(platforms: readonly SocialPlatform[]): McpNetworkRules[] {
  const wanted = SOCIAL_PLATFORMS.filter((platform) => platforms.includes(platform));
  return wanted.map((platform) => {
    const formats = Object.entries(POST_RULES[platform]) as [
      PostFormat,
      (typeof POST_RULES)[SocialPlatform][PostFormat],
    ][];
    const comment = COMMENT_RULES[platform];
    const collabFormats = COLLAB_FORMATS[platform];
    return {
      rede: platform,
      nome: PLATFORM_LABELS[platform],
      formatos: formats.flatMap(([format, rule]) =>
        rule
          ? [
              {
                formato: format,
                legenda: {
                  maximo: rule.caption.max,
                  contagem: rule.caption.count,
                  obrigatoria: rule.caption.required,
                  ...(rule.caption.maxHashtags !== undefined && { hashtags: rule.caption.maxHashtags }),
                  ...(rule.caption.maxMentions !== undefined && { mencoes: rule.caption.maxMentions }),
                },
                midia: {
                  minimo: rule.media.min,
                  maximo: rule.media.max,
                  tipos: rule.media.items.map((item) => ({
                    tipo: item.kind,
                    mimes: [...item.mimes],
                    tamanho_maximo_bytes: item.maxBytes,
                    ...(item.minDurationMs !== undefined && { duracao_minima_s: item.minDurationMs / 1000 }),
                    ...(item.maxDurationMs !== undefined && { duracao_maxima_s: item.maxDurationMs / 1000 }),
                  })),
                  ...(rule.media.aspect && {
                    proporcao: {
                      minima: round(rule.media.aspect.min),
                      maxima: round(rule.media.aspect.max),
                      so_a_primeira: rule.media.aspect.firstOnly,
                    },
                  }),
                },
                ...(rule.dailyLimit !== undefined && { limite_diario: rule.dailyLimit }),
              },
            ]
          : [],
      ),
      primeiro_comentario: comment
        ? {
            maximo: comment.max,
            ...(comment.maxHashtags !== undefined && { hashtags: comment.maxHashtags }),
            ...(comment.maxMentions !== undefined && { mencoes: comment.maxMentions }),
          }
        : null,
      ...(collabFormats && {
        colaboradores: { maximo: COLLAB_MAX, formatos: [...collabFormats], regra: MCP_COLLAB_RULE },
      }),
    };
  });
}

const FORMAT_LABELS: Readonly<Record<PostFormat, string>> = Object.freeze({
  PHOTO: 'foto',
  CAROUSEL: 'carrossel',
  REEL: 'reel',
  TEXT: 'texto',
  LINK: 'link',
  VIDEO: 'vídeo',
});

const fmtNumber = (value: number) => value.toLocaleString('pt-BR');
const fmtBytes = (bytes: number) => `${fmtNumber(Math.round(bytes / MB))} MB`;
const fmtSeconds = (seconds: number) =>
  seconds >= 60 && seconds % 60 === 0 ? `${fmtNumber(seconds / 60)} min` : `${fmtNumber(seconds)} s`;

function describeFormat(rule: McpFormatRules): string {
  const parts = [
    `legenda até ${fmtNumber(rule.legenda.maximo)} caracteres${rule.legenda.obrigatoria ? ' (obrigatória)' : ''}`,
  ];
  if (rule.legenda.hashtags !== undefined) parts.push(`até ${rule.legenda.hashtags} hashtags`);
  if (rule.legenda.mencoes !== undefined) parts.push(`até ${rule.legenda.mencoes} menções`);
  if (rule.midia.maximo === 0) parts.push('sem mídia');
  else {
    const count =
      rule.midia.minimo === rule.midia.maximo
        ? `${rule.midia.minimo} mídia${rule.midia.minimo > 1 ? 's' : ''}`
        : `${rule.midia.minimo} a ${rule.midia.maximo} mídias`;
    const kinds = rule.midia.tipos.map((item) => {
      const name = item.tipo === 'IMAGE' ? 'imagem' : 'vídeo';
      const extra = [`até ${fmtBytes(item.tamanho_maximo_bytes)}`];
      if (item.duracao_minima_s !== undefined) extra.push(`mín. ${fmtSeconds(item.duracao_minima_s)}`);
      if (item.duracao_maxima_s !== undefined) extra.push(`máx. ${fmtSeconds(item.duracao_maxima_s)}`);
      return `${name} ${item.mimes.map((mime) => mime.split('/')[1]).join('/')} (${extra.join(', ')})`;
    });
    parts.push(`${count}: ${kinds.join(' ou ')}`);
    if (rule.midia.proporcao) {
      parts.push(
        `proporção (largura/altura) de ${fmtNumber(rule.midia.proporcao.minima)} a ${fmtNumber(rule.midia.proporcao.maxima)}`,
      );
    }
  }
  if (rule.limite_diario !== undefined) parts.push(`até ${rule.limite_diario} posts por dia`);
  return `  - ${FORMAT_LABELS[rule.formato]} (${rule.formato}): ${parts.join('; ')}.`;
}

export interface McpInstructionsInput {
  /** Endereço do conector (`mcpConnectorUrl`). */
  connectorUrl: string;
  location: { id: string; name: string; timezone: string; approvalMode: ApprovalMode };
  /** Redes conectadas da sub-conta. */
  platforms: readonly SocialPlatform[];
}

/** Texto das "Instruções para o Claude" do projeto do cliente (MCP-04.1). Função pura. */
export function buildMcpInstructions(input: McpInstructionsInput): string {
  const { location } = input;
  const rules = mcpNetworkRules(input.platforms);
  const approval =
    location.approvalMode === 'NONE'
      ? 'Esta sub-conta não exige aprovação: o post agendado sai no horário.'
      : `Esta sub-conta exige aprovação (${APPROVAL_MODE_LABELS[location.approvalMode]}): o post agendado fica pendente até a equipe aprovar no CRM.`;
  const lines = [
    `Este projeto é do cliente "${location.name}" no CRM Sociais.`,
    '',
    `Conector MCP: ${input.connectorUrl}`,
    `Sub-conta: ${location.name}`,
    `Id da sub-conta (subconta_id): ${location.id}`,
    `Fuso horário: ${location.timezone} (datas e horas sempre neste fuso)`,
    `Aprovação: ${approval}`,
    '',
    'Regras:',
    `- Use sempre o subconta_id ${location.id} em todas as ferramentas do CRM. Nunca use outra sub-conta neste projeto, nem adivinhe o id.`,
    '- Antes de criar posts, consulte listar_contas (contas e formatos), regras_das_redes e, se quiser sugerir horário, melhores_horarios.',
    `- Crie como rascunho (modo "rascunho") a menos que eu peça para agendar. Para agendar (modo "agendar"), o horário precisa estar a pelo menos ${MCP_SCHEDULE_LEAD_MINUTES} minutos no futuro.`,
    '- Você não aprova nem publica na hora: a equipe aprova e acompanha no CRM.',
    '- Imagens e vídeos criados ou anexados aqui entram no CRM pela ferramenta enviar_midia; use o midia_id devolvido no post.',
    `- Para vários posts, use criar_posts_em_lote (até ${MCP_BATCH_MAX} por chamada). Se algum voltar recusado, corrija o campo indicado e envie só ele de novo.`,
    '- Escreva tudo em português do Brasil.',
    '',
  ];
  if (rules.length === 0) {
    lines.push('Redes conectadas: nenhuma ainda. Peça à equipe para conectar as redes do cliente no CRM.');
  } else {
    lines.push(
      `Redes conectadas: ${rules.map((rule) => rule.nome).join(', ')}.`,
      '',
      'Limites de cada rede:',
    );
    for (const rule of rules) {
      lines.push(`- ${rule.nome}:`);
      for (const format of rule.formatos) lines.push(describeFormat(format));
      if (rule.primeiro_comentario) {
        lines.push(`  - primeiro comentário: até ${fmtNumber(rule.primeiro_comentario.maximo)} caracteres.`);
      }
      if (rule.colaboradores) lines.push(`  - colaboradores: ${rule.colaboradores.regra}`);
    }
  }
  return lines.join('\n');
}
