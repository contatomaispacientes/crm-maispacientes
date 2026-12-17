import {
  LABEL_ERROR_MESSAGES,
  POST_FAILURE_MESSAGES,
  POST_HOLD_MESSAGES,
  QUEUE_ERROR_MESSAGES,
  type PostFailureMessageKey,
  type PostHoldReason,
  type PostTargetStatus,
  type PostValidationTargetIssues,
  type SocialAccountStatus,
} from '@crmsociais/shared';
import { agencyErrorMessage } from '@/lib/agency-errors';
import { ApiError } from '@/lib/http';

/** Códigos da spec 02 (design, Erros), em pt-BR para a tela. */
const MESSAGES: Record<string, string> = {
  POST_NOT_FOUND: 'Não encontramos este post. Ele pode ter sido apagado.',
  SOCIAL_ACCOUNT_NOT_FOUND: 'Uma das contas escolhidas não existe mais nesta sub-conta.',
  ASSET_NOT_FOUND: 'Uma das mídias não existe mais. Remova-a e tente de novo.',
  ASSET_NOT_READY: 'Uma das mídias ainda está sendo enviada. Aguarde o envio terminar.',
  DUPLICATE_TARGET: 'A mesma conta aparece duas vezes no post.',
  ACCOUNT_NOT_ACTIVE: 'Há contas que precisam ser reconectadas antes de publicar.',
  POST_LOCKED: 'Parte do post já saiu para publicação e não pode mais mudar.',
  POST_VERSION_CONFLICT: 'Outra pessoa salvou este post antes. Recarregue para ver a versão atual.',
  POST_NOT_RETRYABLE: 'Este destino não pode ser tentado de novo agora.',
  POST_NOT_DELETABLE: 'Só dá para apagar post sem destino agendado, retido ou em publicação.',
  ASSET_IN_USE: 'Esta mídia está em um post que ainda não terminou.',
  POST_VALIDATION_FAILED: 'O post não atende às regras de alguma rede. Confira os avisos.',
  SCHEDULE_IN_PAST: 'Escolha um horário no futuro.',
  SCHEDULE_TOO_FAR: 'O horário pode ser no máximo daqui a um ano.',
  // Spec 06 (seção 3.6).
  POST_ALREADY_IN_SERIES: 'Este post já faz parte de uma repetição.',
  SERIES_NOT_FOUND: 'Não encontramos esta repetição. Ela pode ter sido encerrada.',
  IMPORT_NOT_FOUND: 'Não encontramos esta importação.',
  IMPORT_ALREADY_UNDONE: 'Esta importação já foi desfeita.',
  IMPORT_INVALID_ROWS: 'Há linhas com erro. Corrija a planilha e envie de novo.',
  // Spec 08 (seção 3.7). A mudança do post durante a decisão reusa POST_VERSION_CONFLICT.
  APPROVAL_DISABLED: 'A aprovação está desligada nesta sub-conta.',
  APPROVAL_INVALID_TRANSITION: 'O status de aprovação deste post mudou. Recarregue para ver as ações atuais.',
  APPROVAL_COMMENT_REQUIRED: 'Escreva o que precisa ser ajustado.',
  APPROVAL_LINK_INVALID: 'Este link não é mais válido. Peça um novo à agência.',
  APPROVAL_LINK_NOT_FOUND: 'Não encontramos este link de aprovação.',
  // Spec 11 (seção 3.5): "Adicionar à fila", "Reaproveitar na fila" e o composer do item.
  ...QUEUE_ERROR_MESSAGES,
  // Spec 12 (seção 3.3): categorias e tags.
  ...LABEL_ERROR_MESSAGES,
};

/** Texto de um erro das rotas de posts. Sem entrada própria, vale a regra da agência. */
export function postErrorMessage(error: unknown): string {
  if (error instanceof ApiError && MESSAGES[error.code]) return MESSAGES[error.code]!;
  return agencyErrorMessage(error);
}

const detailsOf = (error: unknown, code: string): Record<string, unknown> | null =>
  error instanceof ApiError && error.code === code && typeof error.details === 'object' && error.details
    ? (error.details as Record<string, unknown>)
    : null;

/**
 * Problemas por destino do 422 `POST_VALIDATION_FAILED` (AGE-02.2) e do 422 `QUEUE_ITEM_INVALID`
 * das filas, que traz os problemas no mesmo formato (FIL-02.3).
 */
export function postValidationIssues(error: unknown): PostValidationTargetIssues[] {
  const targets = (detailsOf(error, 'POST_VALIDATION_FAILED') ?? detailsOf(error, 'QUEUE_ITEM_INVALID'))
    ?.targets;
  return Array.isArray(targets) ? (targets as PostValidationTargetIssues[]) : [];
}

/** Contas que impedem agendar, do 409 `ACCOUNT_NOT_ACTIVE` (AGE-03.3). */
export function inactiveAccounts(
  error: unknown,
): { accountId: string; name: string; status: SocialAccountStatus }[] {
  const accounts = detailsOf(error, 'ACCOUNT_NOT_ACTIVE')?.accounts;
  return Array.isArray(accounts)
    ? (accounts as { accountId: string; name: string; status: SocialAccountStatus }[])
    : [];
}

/** Destinos que travam a ação, do 409 `POST_LOCKED` (AGE-04.2). */
export function lockedTargets(
  error: unknown,
): { targetId: string; accountId: string; status: PostTargetStatus }[] {
  const targets = detailsOf(error, 'POST_LOCKED')?.targets;
  return Array.isArray(targets)
    ? (targets as { targetId: string; accountId: string; status: PostTargetStatus }[])
    : [];
}

/** Motivo da falha ou da retenção de um destino, em pt-BR (AGE-08.3, AGE-09). */
export const failureMessage = (key: PostFailureMessageKey) => POST_FAILURE_MESSAGES[key];
export const holdMessage = (reason: PostHoldReason) => POST_HOLD_MESSAGES[reason];
