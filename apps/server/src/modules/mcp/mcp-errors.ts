import {
  type McpErrorCode,
  type McpToolErrorData,
  mcpToolError,
  mcpZodError,
  type PostIssue,
  z,
} from '@crmsociais/shared';
import { HttpException } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';

/** Recusa de uma ferramenta, já no formato de MCP-03.5. */
export class McpToolFailure extends Error {
  constructor(public readonly data: McpToolErrorData) {
    super(data.codigo);
    this.name = 'McpToolFailure';
  }

  static of(codigo: McpErrorCode, campo?: string): McpToolFailure {
    return new McpToolFailure(mcpToolError(codigo, campo));
  }
}

/** Campo do composer → argumento do conector (o Claude corrige o que ele mandou). */
const FIELD_NAMES: Readonly<Record<string, string>> = {
  caption: 'legenda',
  captionOverride: 'legenda',
  firstComment: 'primeiro_comentario',
  firstCommentOverride: 'primeiro_comentario',
  mediaAssetIds: 'midia_ids',
  media: 'midia_ids',
  targets: 'contas',
  accountId: 'conta_id',
  format: 'formato',
  options: 'opcoes',
  plannedAt: 'data',
  schedule: 'data',
  at: 'data',
  categoryId: 'categoria_id',
  tagIds: 'tags',
  version: 'versao',
};

/** `targets.2.options.title` → `contas.2.opcoes.title`; `media[2]` → `midia_ids.2`. */
export function mcpField(path: string): string {
  return path
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean)
    .map((part) => FIELD_NAMES[part] ?? part)
    .join('.');
}

/** Campo de cada código de domínio que não traz o caminho nos detalhes. */
const CODE_FIELDS: Readonly<Record<string, string>> = {
  SOCIAL_ACCOUNT_NOT_FOUND: 'contas',
  DUPLICATE_TARGET: 'contas',
  ACCOUNT_NOT_ACTIVE: 'contas',
  ASSET_NOT_FOUND: 'midia_ids',
  ASSET_NOT_READY: 'midia_ids',
  CATEGORY_NOT_FOUND: 'categoria_id',
  CATEGORY_ARCHIVED: 'categoria_id',
  TAG_NOT_FOUND: 'tags',
  TAG_LIMIT_REACHED: 'tags',
  POST_TAG_LIMIT: 'tags',
  SCHEDULE_IN_PAST: 'data',
  SCHEDULE_TOO_FAR: 'data',
  POST_VERSION_CONFLICT: 'versao',
  POST_NOT_FOUND: 'post_id',
  POST_NATIVE_READ_ONLY: 'post_id',
};

export interface McpErrorContext {
  /** Contas na ordem dos argumentos, para apontar `contas.<n>`. */
  accountIds?: readonly string[];
  indice?: number;
}

interface TargetIssuesDetail {
  targets?: { accountId: string; issues: PostIssue[] }[];
  accounts?: { accountId: string; name: string }[];
  issues?: { path: string; message: string }[];
}

function contaField(accountIds: readonly string[] | undefined, accountId: string, rest?: string): string {
  const index = accountIds?.indexOf(accountId) ?? -1;
  const base = index >= 0 ? `contas.${index}` : 'contas';
  return rest ? `${base}.${mcpField(rest)}` : base;
}

function fromDomain(error: DomainException, ctx: McpErrorContext): McpToolErrorData {
  const details = (error.details ?? {}) as TargetIssuesDetail;
  let campo = CODE_FIELDS[error.code];
  let mensagem = error.message;
  const firstTarget = details.targets?.[0];
  if (error.code === 'POST_VALIDATION_FAILED' && firstTarget) {
    const issue = firstTarget.issues[0];
    // A conferência é a da tela: todas as falhas vão na mensagem; o campo é o da primeira.
    const all = (details.targets ?? []).flatMap((target) => target.issues.map((item) => item.message));
    mensagem = `${error.message}: ${[...new Set(all)].join('; ')}`;
    const field = issue?.field && /^(caption|options|format)/.test(issue.field) ? issue.field : undefined;
    campo = issue?.field?.startsWith('media')
      ? 'midia_ids'
      : contaField(ctx.accountIds, firstTarget.accountId, field);
  } else if (error.code === 'ACCOUNT_NOT_ACTIVE' && details.accounts?.[0]) {
    mensagem = `${error.message}: ${details.accounts.map((account) => account.name).join(', ')}`;
    campo = contaField(ctx.accountIds, details.accounts[0].accountId);
  } else if (details.issues?.[0]) {
    campo = mcpField(details.issues[0].path);
    mensagem = details.issues[0].message || error.message;
  }
  return {
    codigo: error.code,
    mensagem,
    ...(campo && { campo }),
    ...(ctx.indice !== undefined && { indice: ctx.indice }),
  };
}

/** Qualquer falha de uma ferramenta → erro de ferramenta (MCP-03.5). `null` = erro inesperado. */
export function toMcpToolError(error: unknown, ctx: McpErrorContext = {}): McpToolErrorData | null {
  const withIndex = (data: McpToolErrorData): McpToolErrorData =>
    ctx.indice === undefined ? data : { ...data, indice: ctx.indice };
  if (error instanceof McpToolFailure) return withIndex(error.data);
  if (error instanceof z.ZodError) return mcpZodError(error, ctx.indice);
  if (error instanceof DomainException) return fromDomain(error, ctx);
  if (error instanceof HttpException) {
    const status = error.getStatus();
    if (status === 404)
      return withIndex({ codigo: 'NOT_FOUND', mensagem: 'Recurso não encontrado nesta sub-conta.' });
    if (status === 403) return withIndex(mcpToolError('FORBIDDEN'));
    if (status === 429) return withIndex(mcpToolError('RATE_LIMITED'));
    if (status < 500) return withIndex(mcpToolError('VALIDATION_ERROR'));
  }
  return null;
}
