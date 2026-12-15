/** Contratos da aprovação (spec 08, seção 3.2): modos, status, ações e a máquina de estados. */

export const APPROVAL_MODES = ['NONE', 'INTERNAL', 'CLIENT', 'INTERNAL_AND_CLIENT'] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

export const APPROVAL_STATUSES = [
  'NONE',
  'PENDING_INTERNAL',
  'PENDING_CLIENT',
  'CHANGES_REQUESTED',
  'APPROVED',
] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const APPROVAL_ACTIONS = [
  'SUBMIT',
  'APPROVE',
  'REQUEST_CHANGES',
  'SEND_TO_CLIENT',
  'CLIENT_APPROVE',
  'CLIENT_REQUEST_CHANGES',
  'AUTO_APPROVE',
  'RESET',
] as const;
export type ApprovalAction = (typeof APPROVAL_ACTIONS)[number];

/** Ações que a equipe pede pela rota `POST .../posts/:postId/approval` (seção 3.4). */
export const APPROVAL_TEAM_ACTIONS = ['SUBMIT', 'APPROVE', 'REQUEST_CHANGES', 'SEND_TO_CLIENT'] as const;
export type ApprovalTeamAction = (typeof APPROVAL_TEAM_ACTIONS)[number];

/** Decisões do cliente pelo link (seção 3.5). */
export const APPROVAL_DECISIONS = ['APPROVE', 'REQUEST_CHANGES'] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

/**
 * Quem age: `EDITOR` = só `POSTS_EDIT`; `MANAGER` = `POSTS_PUBLISH` (OWNER e ADMIN atuam como
 * MANAGER); `CLIENT` = o cliente pelo link. VIEWER não faz nenhuma ação.
 */
export const APPROVAL_ACTORS = ['EDITOR', 'MANAGER', 'CLIENT'] as const;
export type ApprovalActor = (typeof APPROVAL_ACTORS)[number];

export type ApprovalErrorCode = 'APPROVAL_DISABLED' | 'APPROVAL_INVALID_TRANSITION';

export type ApprovalTransitionResult =
  | { ok: true; status: ApprovalStatus }
  | { ok: false; error: ApprovalErrorCode };

/** Teto do comentário (APR-03.5). */
export const APPROVAL_COMMENT_MAX = 2_000;
/** Período do link: de 1 a 62 dias locais, inclusivos (APR-03.1). */
export const APPROVAL_LINK_MAX_DAYS = 62;
/** Validade do link, em dias (APR-03.1). */
export const APPROVAL_LINK_VALIDITY = Object.freeze({ min: 1, max: 30, default: 7 });
/** Nome de quem aprova (APR-03.1). */
export const APPROVAL_CLIENT_NAME_MAX = 120;

/** Ações que exigem comentário (APR-02.2, APR-03.5). */
export const approvalCommentRequired = (action: ApprovalAction): boolean =>
  action === 'REQUEST_CHANGES' || action === 'CLIENT_REQUEST_CHANGES';

/** Primeira etapa exigida pelo modo (APR-04.1); `null` sem aprovação. */
export function approvalFirstStage(mode: ApprovalMode): 'PENDING_INTERNAL' | 'PENDING_CLIENT' | null {
  if (mode === 'NONE') return null;
  return mode === 'CLIENT' ? 'PENDING_CLIENT' : 'PENDING_INTERNAL';
}

/** Se o modo inclui a etapa interna ou a do cliente. */
export const approvalIncludesInternal = (mode: ApprovalMode) =>
  mode === 'INTERNAL' || mode === 'INTERNAL_AND_CLIENT';
export const approvalIncludesClient = (mode: ApprovalMode) =>
  mode === 'CLIENT' || mode === 'INTERNAL_AND_CLIENT';

const ACTORS: Readonly<Record<ApprovalAction, readonly ApprovalActor[]>> = {
  SUBMIT: ['EDITOR', 'MANAGER'],
  APPROVE: ['MANAGER'],
  REQUEST_CHANGES: ['MANAGER'],
  SEND_TO_CLIENT: ['MANAGER'],
  CLIENT_APPROVE: ['CLIENT'],
  CLIENT_REQUEST_CHANGES: ['CLIENT'],
  AUTO_APPROVE: ['MANAGER'],
  // "Sistema" na tabela: aplicado na edição feita pela equipe, com o papel de quem editou.
  RESET: ['EDITOR', 'MANAGER'],
};

const FROM: Readonly<Record<ApprovalAction, readonly ApprovalStatus[]>> = {
  SUBMIT: ['NONE', 'CHANGES_REQUESTED'],
  APPROVE: ['PENDING_INTERNAL'],
  REQUEST_CHANGES: ['PENDING_INTERNAL'],
  SEND_TO_CLIENT: ['NONE', 'CHANGES_REQUESTED'],
  CLIENT_APPROVE: ['PENDING_CLIENT'],
  CLIENT_REQUEST_CHANGES: ['PENDING_CLIENT'],
  AUTO_APPROVE: ['NONE', 'PENDING_INTERNAL'],
  RESET: ['APPROVED'],
};

/**
 * Próximo status de aprovação (seção 3.2), usada pela api e pelo web (botões).
 *
 * - Modo `NONE` → `APPROVAL_DISABLED`, qualquer que seja a ação.
 * - Ator sem direito à ação, status de origem fora da tabela ou modo sem destino na tabela →
 *   `APPROVAL_INVALID_TRANSITION` (a permissão já é conferida antes pela api, com 403).
 * - As linhas da tabela sem modo (`REQUEST_CHANGES`, `CLIENT_APPROVE`, `CLIENT_REQUEST_CHANGES`)
 *   valem em qualquer modo diferente de `NONE`: um post que ficou numa etapa depois de o modo
 *   mudar (APR-01.3) ainda pode ser decidido.
 * - `RESET` no modo `INTERNAL` feito por `MANAGER` mantém `APPROVED` (APR-04.1, APR-02.3).
 */
export function approvalTransition(
  mode: ApprovalMode,
  status: ApprovalStatus,
  action: ApprovalAction,
  actor: ApprovalActor,
): ApprovalTransitionResult {
  if (mode === 'NONE') return { ok: false, error: 'APPROVAL_DISABLED' };
  const invalid: ApprovalTransitionResult = { ok: false, error: 'APPROVAL_INVALID_TRANSITION' };
  if (!ACTORS[action].includes(actor) || !FROM[action].includes(status)) return invalid;

  const to = (next: ApprovalStatus | null): ApprovalTransitionResult =>
    next ? { ok: true, status: next } : invalid;

  switch (action) {
    case 'SUBMIT':
      return to(approvalIncludesInternal(mode) ? 'PENDING_INTERNAL' : null);
    case 'APPROVE':
    case 'AUTO_APPROVE':
      if (mode === 'INTERNAL') return to('APPROVED');
      return to(mode === 'INTERNAL_AND_CLIENT' ? 'PENDING_CLIENT' : null);
    case 'REQUEST_CHANGES':
    case 'CLIENT_REQUEST_CHANGES':
      return to('CHANGES_REQUESTED');
    case 'SEND_TO_CLIENT':
      return to(mode === 'CLIENT' ? 'PENDING_CLIENT' : null);
    case 'CLIENT_APPROVE':
      return to('APPROVED');
    case 'RESET':
      if (mode === 'INTERNAL' && actor === 'MANAGER') return to('APPROVED');
      return to(approvalFirstStage(mode));
  }
}

/** Ações que a pessoa pode pedir por botão: `AUTO_APPROVE` e `RESET` são automáticas. */
const MANUAL_ACTIONS: readonly ApprovalAction[] = [
  'SUBMIT',
  'APPROVE',
  'REQUEST_CHANGES',
  'SEND_TO_CLIENT',
  'CLIENT_APPROVE',
  'CLIENT_REQUEST_CHANGES',
];

/** Botões que o ator vê para o post no modo e status atuais (APR-02.4). */
export function allowedApprovalActions(
  mode: ApprovalMode,
  status: ApprovalStatus,
  actor: ApprovalActor,
): ApprovalAction[] {
  return MANUAL_ACTIONS.filter((action) => approvalTransition(mode, status, action, actor).ok);
}

/** Ator da equipe a partir das permissões da sub-conta; `null` para quem só vê. */
export function approvalActorFor(permissions: { canEdit: boolean; canPublish: boolean }): ApprovalActor | null {
  if (permissions.canPublish) return 'MANAGER';
  return permissions.canEdit ? 'EDITOR' : null;
}

// ---------------------------------------------------------------------------------------------
// Rótulos pt-BR (seção 3.6)
// ---------------------------------------------------------------------------------------------

export const APPROVAL_MODE_LABELS: Readonly<Record<ApprovalMode, string>> = Object.freeze({
  NONE: 'Sem aprovação',
  INTERNAL: 'Interna',
  CLIENT: 'Cliente',
  INTERNAL_AND_CLIENT: 'Interna e cliente',
});

export const APPROVAL_MODE_DESCRIPTIONS: Readonly<Record<ApprovalMode, string>> = Object.freeze({
  NONE: 'Os posts são agendados e publicados sem etapa de aprovação.',
  INTERNAL:
    'Quem cria envia para aprovação e o social media aprova. Ao agendar, o social media já aprova.',
  CLIENT: 'O cliente aprova os posts por um link, sem login, antes da publicação.',
  INTERNAL_AND_CLIENT: 'O social media aprova primeiro e depois o cliente aprova pelo link.',
});

export const APPROVAL_STATUS_LABELS: Readonly<Record<ApprovalStatus, string>> = Object.freeze({
  NONE: 'Sem aprovação',
  PENDING_INTERNAL: 'Aguardando aprovação',
  PENDING_CLIENT: 'Aguardando cliente',
  CHANGES_REQUESTED: 'Ajuste pedido',
  APPROVED: 'Aprovado',
});

export const APPROVAL_ACTION_LABELS: Readonly<Record<ApprovalAction, string>> = Object.freeze({
  SUBMIT: 'Enviar para aprovação',
  APPROVE: 'Aprovar',
  REQUEST_CHANGES: 'Pedir ajuste',
  SEND_TO_CLIENT: 'Enviar ao cliente',
  CLIENT_APPROVE: 'Aprovado pelo cliente',
  CLIENT_REQUEST_CHANGES: 'Ajuste pedido pelo cliente',
  AUTO_APPROVE: 'Aprovado ao agendar',
  RESET: 'Aprovação reiniciada pela edição',
});

/** Filtro da lista e do calendário (APR-02.5): `PENDING` = interna ou do cliente. */
export const APPROVAL_FILTERS = ['PENDING', 'CHANGES_REQUESTED'] as const;
export type ApprovalFilter = (typeof APPROVAL_FILTERS)[number];

export const APPROVAL_FILTER_LABELS: Readonly<Record<ApprovalFilter, string>> = Object.freeze({
  PENDING: 'Aguardando aprovação',
  CHANGES_REQUESTED: 'Ajuste pedido',
});

/** Status de aprovação de cada filtro. */
export const APPROVAL_FILTER_STATUSES: Readonly<Record<ApprovalFilter, readonly ApprovalStatus[]>> =
  Object.freeze({
    PENDING: ['PENDING_INTERNAL', 'PENDING_CLIENT'],
    CHANGES_REQUESTED: ['CHANGES_REQUESTED'],
  });

/** Status que o cliente vê na página do link (APR-03.4). */
export const APPROVAL_CLIENT_VISIBLE_STATUSES: readonly ApprovalStatus[] = Object.freeze([
  'PENDING_CLIENT',
  'APPROVED',
  'CHANGES_REQUESTED',
]);

/** Mensagem única do link inválido, vencido ou revogado (APR-03.7). */
export const APPROVAL_LINK_INVALID_MESSAGE = 'Este link não é mais válido. Peça um novo à agência.';
