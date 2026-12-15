import { describe, expect, it } from 'vitest';
import { CalendarQuery, ListPostsQuery } from './posts.js';
import {
  ApprovalActionBody,
  ApprovalDecisionBody,
  ApprovalInspectBody,
  ApprovalLinkCreateBody,
  ApprovalModeBody,
} from './approvals.js';

const TOKEN = `${'a'.repeat(22)}.${'b'.repeat(22)}.${'c'.repeat(43)}`;
const POST = '22222222-2222-4222-8222-222222222222';

describe('[APR-02.1] [APR-02.2] corpo da ação de aprovação', () => {
  it('[APR-02.1] aceita as quatro ações da equipe com a versão', () => {
    for (const action of ['SUBMIT', 'APPROVE', 'SEND_TO_CLIENT'] as const) {
      expect(ApprovalActionBody.safeParse({ action, version: 1 }).success).toBe(true);
    }
    expect(
      ApprovalActionBody.safeParse({ action: 'REQUEST_CHANGES', version: 2, comment: 'Trocar a foto' })
        .success,
    ).toBe(true);
  });

  it('[APR-02.1] recusa ações automáticas, do cliente e campos extras', () => {
    for (const action of ['AUTO_APPROVE', 'RESET', 'CLIENT_APPROVE', 'CLIENT_REQUEST_CHANGES']) {
      expect(ApprovalActionBody.safeParse({ action, version: 1 }).success).toBe(false);
    }
    expect(ApprovalActionBody.safeParse({ action: 'SUBMIT', version: 1, extra: true }).success).toBe(false);
    expect(ApprovalActionBody.safeParse({ action: 'SUBMIT' }).success).toBe(false);
    expect(ApprovalActionBody.safeParse({ action: 'SUBMIT', version: 0 }).success).toBe(false);
  });

  it('[APR-02.2] pedir ajuste exige comentário não vazio, até 2.000 caracteres', () => {
    const missing = ApprovalActionBody.safeParse({ action: 'REQUEST_CHANGES', version: 1 });
    expect(missing.success).toBe(false);
    expect(missing.error?.issues[0]?.path).toEqual(['comment']);
    expect(
      ApprovalActionBody.safeParse({ action: 'REQUEST_CHANGES', version: 1, comment: '   ' }).success,
    ).toBe(false);
    expect(
      ApprovalActionBody.safeParse({ action: 'REQUEST_CHANGES', version: 1, comment: 'x'.repeat(2001) })
        .success,
    ).toBe(false);
    expect(
      ApprovalActionBody.safeParse({ action: 'REQUEST_CHANGES', version: 1, comment: 'x'.repeat(2000) })
        .success,
    ).toBe(true);
    expect(ApprovalActionBody.safeParse({ action: 'APPROVE', version: 1, comment: 'ok\u0000' }).success).toBe(
      false,
    );
  });

  it('[APR-01.1] modo de aprovação: só os quatro valores', () => {
    for (const mode of ['NONE', 'INTERNAL', 'CLIENT', 'INTERNAL_AND_CLIENT']) {
      expect(ApprovalModeBody.safeParse({ mode }).success).toBe(true);
    }
    expect(ApprovalModeBody.safeParse({ mode: 'ALL' }).success).toBe(false);
  });
});

describe('[APR-03.1] criação do link', () => {
  it('[APR-03.1] padrões: validade 7 dias, sem cliente, sem enviar posts', () => {
    expect(ApprovalLinkCreateBody.parse({ fromDate: '2027-01-01', toDate: '2027-01-31' })).toEqual({
      fromDate: '2027-01-01',
      toDate: '2027-01-31',
      clientName: null,
      expiresInDays: 7,
      includePosts: false,
    });
  });

  it('[APR-03.1] período de 1 a 62 dias, inclusivo', () => {
    const body = (fromDate: string, toDate: string) => ApprovalLinkCreateBody.safeParse({ fromDate, toDate });
    expect(body('2027-01-01', '2027-01-01').success).toBe(true);
    expect(body('2027-01-01', '2027-03-03').success).toBe(true); // 62 dias
    expect(body('2027-01-01', '2027-03-04').success).toBe(false); // 63 dias
    expect(body('2027-01-02', '2027-01-01').success).toBe(false);
  });

  it('[APR-03.1] validade de 1 a 30 dias e nome até 120 caracteres', () => {
    const base = { fromDate: '2027-01-01', toDate: '2027-01-31' };
    expect(ApprovalLinkCreateBody.safeParse({ ...base, expiresInDays: 0 }).success).toBe(false);
    expect(ApprovalLinkCreateBody.safeParse({ ...base, expiresInDays: 31 }).success).toBe(false);
    expect(ApprovalLinkCreateBody.safeParse({ ...base, expiresInDays: 30 }).success).toBe(true);
    expect(ApprovalLinkCreateBody.safeParse({ ...base, clientName: 'x'.repeat(121) }).success).toBe(false);
    expect(ApprovalLinkCreateBody.parse({ ...base, clientName: '  Dra. Ana  ' }).clientName).toBe('Dra. Ana');
    expect(ApprovalLinkCreateBody.parse({ ...base, clientName: '   ' }).clientName).toBeNull();
    expect(ApprovalLinkCreateBody.safeParse({ ...base, other: 1 }).success).toBe(false);
  });
});

describe('[APR-03.5] rotas públicas do link', () => {
  it('[APR-03.9] inspect aceita só o token no formato do convite', () => {
    expect(ApprovalInspectBody.safeParse({ token: TOKEN }).success).toBe(true);
    expect(ApprovalInspectBody.safeParse({ token: 'abc' }).success).toBe(false);
    expect(ApprovalInspectBody.safeParse({ token: TOKEN, postId: POST }).success).toBe(false);
  });

  it('[APR-03.5] decisão: aprovar sem comentário; pedir ajuste exige comentário', () => {
    const base = { token: TOKEN, postId: POST, version: 3 };
    expect(ApprovalDecisionBody.safeParse({ ...base, decision: 'APPROVE' }).success).toBe(true);
    expect(ApprovalDecisionBody.safeParse({ ...base, decision: 'REQUEST_CHANGES' }).success).toBe(false);
    expect(
      ApprovalDecisionBody.safeParse({ ...base, decision: 'REQUEST_CHANGES', comment: 'Mudar a data' })
        .success,
    ).toBe(true);
    expect(ApprovalDecisionBody.safeParse({ ...base, decision: 'SUBMIT' }).success).toBe(false);
    expect(ApprovalDecisionBody.safeParse({ ...base, decision: 'APPROVE', extra: 1 }).success).toBe(false);
  });
});

describe('[APR-02.5] filtro de aprovação', () => {
  it('[APR-02.5] lista e calendário aceitam PENDING e CHANGES_REQUESTED', () => {
    expect(ListPostsQuery.parse({ approval: 'PENDING' }).approval).toBe('PENDING');
    expect(
      CalendarQuery.parse({ from: '2027-01-01', to: '2027-01-31', approval: 'CHANGES_REQUESTED' }).approval,
    ).toBe('CHANGES_REQUESTED');
    expect(ListPostsQuery.safeParse({ approval: 'APPROVED' }).success).toBe(false);
  });
});
