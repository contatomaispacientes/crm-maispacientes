/**
 * Primeiro comentário na Graph API (spec 03, Regra 4): mapa de erro e busca do comentário da
 * própria conta, comuns ao Instagram e ao Facebook. Conferir os códigos na conferência em sandbox
 * (tarefa 19); o que não estiver aqui segue a regra geral da Meta (`meta-graph.ts`): `#190` é acesso
 * (a conta vai para reconexão) e o resto é temporário.
 */
import type { MetaError } from '../meta-graph';
import { CommentRejectedError, type CommentVerifyResult } from './social-publisher';

/** Spam ou conteúdo bloqueado, por código (Facebook) ou subcódigo (Instagram). */
const CONTENT_CODES = new Set([368]);
const CONTENT_SUBCODES = new Set([2207051]);

export function commentErrorMap(error: MetaError): Error | undefined {
  // Sem `instagram_manage_comments` / `pages_manage_engagement`: falha só o comentário (CMP-11.5).
  if (error.code === 10 || error.code === 200)
    return new CommentRejectedError('PERMISSION', 'PERMISSION_MISSING');
  // Objeto não existe mais (post apagado na rede): sem isso, a regra geral marcaria a conta.
  if (error.code === 100 && error.error_subcode === 33) {
    return new CommentRejectedError('POST_UNAVAILABLE', 'POST_UNAVAILABLE');
  }
  if (CONTENT_CODES.has(error.code) || (error.error_subcode && CONTENT_SUBCODES.has(error.error_subcode))) {
    return new CommentRejectedError('CONTENT', 'CONTENT_REJECTED');
  }
  // Parâmetro inválido (texto recusado) sem subcódigo conhecido.
  if (error.code === 100 && error.error_subcode === undefined) {
    return new CommentRejectedError('CONTENT', 'CONTENT_REJECTED');
  }
  return undefined;
}

/** A busca olha os comentários feitos desde 1 min antes do envio. */
export const COMMENT_VERIFY_SLACK_MS = 60_000;
export const COMMENT_VERIFY_LIMIT = '50';

export interface ListedComment {
  id: string;
  text: string;
  authorId: string | undefined;
  at: number;
  permalink: string | null;
}

/** Acha o comentário da própria conta, com o texto exato, feito depois do envio (Regra 4.5). */
export function findOwnComment(
  comments: readonly ListedComment[],
  accountExternalId: string,
  text: string,
  sendStartedAt: Date,
): CommentVerifyResult {
  const since = sendStartedAt.getTime() - COMMENT_VERIFY_SLACK_MS;
  const match = comments.find(
    (c) => c.authorId === accountExternalId && c.text === text && Number.isFinite(c.at) && c.at >= since,
  );
  return match
    ? { status: 'PUBLISHED', result: { externalId: match.id, permalink: match.permalink } }
    : { status: 'NOT_PUBLISHED' };
}

/** A Meta manda o fuso sem dois-pontos (`+0000`). */
export const parseMetaTime = (value: string | undefined) =>
  value ? Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : Number.NaN;
