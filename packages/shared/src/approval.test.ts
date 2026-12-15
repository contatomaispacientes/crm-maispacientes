import { describe, expect, it } from 'vitest';
import {
  APPROVAL_ACTION_LABELS,
  APPROVAL_ACTIONS,
  APPROVAL_ACTORS,
  APPROVAL_MODE_DESCRIPTIONS,
  APPROVAL_MODE_LABELS,
  APPROVAL_MODES,
  APPROVAL_STATUS_LABELS,
  APPROVAL_STATUSES,
  type ApprovalAction,
  type ApprovalActor,
  type ApprovalMode,
  type ApprovalStatus,
  allowedApprovalActions,
  approvalActorFor,
  approvalCommentRequired,
  approvalFirstStage,
  approvalTransition,
} from './approval.js';

type Key = `${ApprovalMode}|${ApprovalStatus}|${ApprovalAction}|${ApprovalActor}`;

/**
 * Oráculo escrito à mão a partir da tabela da seção 3.2: as únicas combinações válidas.
 * Todo o resto é `APPROVAL_DISABLED` (modo NONE) ou `APPROVAL_INVALID_TRANSITION`.
 */
const VALID: Partial<Record<Key, ApprovalStatus>> = {};
const add = (
  modes: ApprovalMode[],
  froms: ApprovalStatus[],
  action: ApprovalAction,
  actors: ApprovalActor[],
  to: ApprovalStatus | ((mode: ApprovalMode, actor: ApprovalActor) => ApprovalStatus),
) => {
  for (const mode of modes)
    for (const from of froms)
      for (const actor of actors)
        VALID[`${mode}|${from}|${action}|${actor}`] = typeof to === 'function' ? to(mode, actor) : to;
};
const ANY: ApprovalMode[] = ['INTERNAL', 'CLIENT', 'INTERNAL_AND_CLIENT'];
const TEAM: ApprovalActor[] = ['EDITOR', 'MANAGER'];

add(['INTERNAL', 'INTERNAL_AND_CLIENT'], ['NONE', 'CHANGES_REQUESTED'], 'SUBMIT', TEAM, 'PENDING_INTERNAL');
add(['INTERNAL'], ['PENDING_INTERNAL'], 'APPROVE', ['MANAGER'], 'APPROVED');
add(['INTERNAL_AND_CLIENT'], ['PENDING_INTERNAL'], 'APPROVE', ['MANAGER'], 'PENDING_CLIENT');
add(ANY, ['PENDING_INTERNAL'], 'REQUEST_CHANGES', ['MANAGER'], 'CHANGES_REQUESTED');
add(['CLIENT'], ['NONE', 'CHANGES_REQUESTED'], 'SEND_TO_CLIENT', ['MANAGER'], 'PENDING_CLIENT');
add(ANY, ['PENDING_CLIENT'], 'CLIENT_APPROVE', ['CLIENT'], 'APPROVED');
add(ANY, ['PENDING_CLIENT'], 'CLIENT_REQUEST_CHANGES', ['CLIENT'], 'CHANGES_REQUESTED');
add(['INTERNAL'], ['NONE', 'PENDING_INTERNAL'], 'AUTO_APPROVE', ['MANAGER'], 'APPROVED');
add(['INTERNAL_AND_CLIENT'], ['NONE', 'PENDING_INTERNAL'], 'AUTO_APPROVE', ['MANAGER'], 'PENDING_CLIENT');
add(['INTERNAL'], ['APPROVED'], 'RESET', TEAM, (_mode, actor) =>
  actor === 'MANAGER' ? 'APPROVED' : 'PENDING_INTERNAL',
);
add(['CLIENT'], ['APPROVED'], 'RESET', TEAM, 'PENDING_CLIENT');
add(['INTERNAL_AND_CLIENT'], ['APPROVED'], 'RESET', TEAM, 'PENDING_INTERNAL');

const ALL: Array<[ApprovalMode, ApprovalStatus, ApprovalAction, ApprovalActor]> = [];
for (const mode of APPROVAL_MODES)
  for (const status of APPROVAL_STATUSES)
    for (const action of APPROVAL_ACTIONS)
      for (const actor of APPROVAL_ACTORS) ALL.push([mode, status, action, actor]);

describe('[APR-02.1] [APR-02.2] [APR-02.3] [APR-04.1] máquina de estados da aprovação', () => {
  it('[APR-01.1] cobre as 4 × 5 × 8 × 3 combinações', () => {
    expect(ALL).toHaveLength(480);
  });

  it.each(ALL)('[APR-02.1] %s · %s · %s · %s segue a tabela da seção 3.2', (mode, status, action, actor) => {
    const expected = VALID[`${mode}|${status}|${action}|${actor}`];
    const result = approvalTransition(mode, status, action, actor);
    if (mode === 'NONE') expect(result).toEqual({ ok: false, error: 'APPROVAL_DISABLED' });
    else if (expected) expect(result).toEqual({ ok: true, status: expected });
    else expect(result).toEqual({ ok: false, error: 'APPROVAL_INVALID_TRANSITION' });
  });

  it('[APR-01.2] no modo NONE toda ação responde APPROVAL_DISABLED', () => {
    for (const [, status, action, actor] of ALL) {
      expect(approvalTransition('NONE', status, action, actor)).toEqual({
        ok: false,
        error: 'APPROVAL_DISABLED',
      });
    }
  });

  it('[APR-02.1] EDITOR envia para aprovação; não aprova nem envia ao cliente', () => {
    expect(approvalTransition('INTERNAL', 'NONE', 'SUBMIT', 'EDITOR')).toEqual({
      ok: true,
      status: 'PENDING_INTERNAL',
    });
    expect(approvalTransition('INTERNAL', 'PENDING_INTERNAL', 'APPROVE', 'EDITOR').ok).toBe(false);
    expect(approvalTransition('CLIENT', 'NONE', 'SEND_TO_CLIENT', 'EDITOR').ok).toBe(false);
  });

  it('[APR-02.3] agendar por MANAGER aprova no INTERNAL e manda ao cliente no INTERNAL_AND_CLIENT', () => {
    expect(approvalTransition('INTERNAL', 'NONE', 'AUTO_APPROVE', 'MANAGER')).toEqual({
      ok: true,
      status: 'APPROVED',
    });
    expect(approvalTransition('INTERNAL_AND_CLIENT', 'PENDING_INTERNAL', 'AUTO_APPROVE', 'MANAGER')).toEqual({
      ok: true,
      status: 'PENDING_CLIENT',
    });
    expect(approvalTransition('CLIENT', 'NONE', 'AUTO_APPROVE', 'MANAGER').ok).toBe(false);
  });

  it('[APR-04.1] editar post aprovado volta à primeira etapa, salvo MANAGER no INTERNAL', () => {
    expect(approvalTransition('INTERNAL', 'APPROVED', 'RESET', 'EDITOR')).toEqual({
      ok: true,
      status: 'PENDING_INTERNAL',
    });
    expect(approvalTransition('INTERNAL', 'APPROVED', 'RESET', 'MANAGER')).toEqual({
      ok: true,
      status: 'APPROVED',
    });
    expect(approvalTransition('CLIENT', 'APPROVED', 'RESET', 'MANAGER')).toEqual({
      ok: true,
      status: 'PENDING_CLIENT',
    });
    expect(approvalTransition('INTERNAL_AND_CLIENT', 'APPROVED', 'RESET', 'MANAGER')).toEqual({
      ok: true,
      status: 'PENDING_INTERNAL',
    });
  });
});

describe('[APR-02.4] auxiliares', () => {
  it('[APR-02.4] botões por ator são exatamente as ações manuais válidas', () => {
    for (const mode of APPROVAL_MODES)
      for (const status of APPROVAL_STATUSES)
        for (const actor of APPROVAL_ACTORS) {
          const expected = APPROVAL_ACTIONS.filter(
            (action) =>
              action !== 'AUTO_APPROVE' &&
              action !== 'RESET' &&
              mode !== 'NONE' &&
              VALID[`${mode}|${status}|${action}|${actor}`] !== undefined,
          );
          expect(allowedApprovalActions(mode, status, actor)).toEqual(expected);
        }
  });

  it('[APR-02.4] MANAGER com post pendente interno vê Aprovar e Pedir ajuste', () => {
    expect(allowedApprovalActions('INTERNAL', 'PENDING_INTERNAL', 'MANAGER')).toEqual([
      'APPROVE',
      'REQUEST_CHANGES',
    ]);
    expect(allowedApprovalActions('NONE', 'NONE', 'MANAGER')).toEqual([]);
  });

  it('[APR-06.1] ator a partir das permissões', () => {
    expect(approvalActorFor({ canEdit: true, canPublish: true })).toBe('MANAGER');
    expect(approvalActorFor({ canEdit: true, canPublish: false })).toBe('EDITOR');
    expect(approvalActorFor({ canEdit: false, canPublish: false })).toBeNull();
  });

  it('[APR-02.2] [APR-03.5] comentário obrigatório só nos pedidos de ajuste', () => {
    expect(APPROVAL_ACTIONS.filter(approvalCommentRequired)).toEqual([
      'REQUEST_CHANGES',
      'CLIENT_REQUEST_CHANGES',
    ]);
  });

  it('[APR-04.1] primeira etapa por modo', () => {
    expect(approvalFirstStage('NONE')).toBeNull();
    expect(approvalFirstStage('INTERNAL')).toBe('PENDING_INTERNAL');
    expect(approvalFirstStage('CLIENT')).toBe('PENDING_CLIENT');
    expect(approvalFirstStage('INTERNAL_AND_CLIENT')).toBe('PENDING_INTERNAL');
  });

  it('[APR-02.5] rótulos pt-BR para todos os valores', () => {
    for (const mode of APPROVAL_MODES) {
      expect(APPROVAL_MODE_LABELS[mode]).toBeTruthy();
      expect(APPROVAL_MODE_DESCRIPTIONS[mode]).toBeTruthy();
    }
    for (const status of APPROVAL_STATUSES) expect(APPROVAL_STATUS_LABELS[status]).toBeTruthy();
    for (const action of APPROVAL_ACTIONS) expect(APPROVAL_ACTION_LABELS[action]).toBeTruthy();
    expect(APPROVAL_STATUS_LABELS.PENDING_INTERNAL).toBe('Aguardando aprovação');
    expect(APPROVAL_STATUS_LABELS.PENDING_CLIENT).toBe('Aguardando cliente');
    expect(APPROVAL_STATUS_LABELS.CHANGES_REQUESTED).toBe('Ajuste pedido');
    expect(APPROVAL_STATUS_LABELS.APPROVED).toBe('Aprovado');
  });
});
