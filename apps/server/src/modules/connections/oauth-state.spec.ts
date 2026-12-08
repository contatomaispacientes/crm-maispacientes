import { createHash } from 'node:crypto';
import { REQUIRED_SCOPES } from '@crmsociais/shared';
import { describe, expect, it } from 'vitest';
import { missingScopes, newFlowId, pkcePair, readState, signState } from './oauth-state';

const SECRET = 'segredo-de-hmac-so-para-testes-0001';

describe('[CON-11.1] state assinado', () => {
  it('[CON-11.1] state assinado devolve o mesmo fluxo', () => {
    const flowId = newFlowId();
    expect(flowId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(readState(signState(flowId, SECRET), SECRET)).toBe(flowId);
  });

  it('[CON-11.1] cada fluxo tem um id novo', () => {
    expect(new Set(Array.from({ length: 50 }, newFlowId)).size).toBe(50);
  });
});

describe('[CON-11.2] state recusado', () => {
  const flowId = newFlowId();
  const state = signState(flowId, SECRET);
  const [, signature] = state.split('.');

  it.each([
    ['ausente', undefined],
    ['vazio', ''],
    ['sem assinatura', flowId],
    ['assinado com outro segredo', signState(flowId, 'outro-segredo-de-hmac-com-32-chars!!')],
    ['outro fluxo com a assinatura deste', `${newFlowId()}.${signature}`],
    ['assinatura adulterada', `${flowId}.${signature!.slice(0, -1)}${signature!.endsWith('A') ? 'B' : 'A'}`],
    ['assinatura truncada', `${flowId}.${signature!.slice(0, 20)}`],
    ['parte a mais', `${state}.x`],
    ['caracteres fora do base64url', `${flowId.slice(0, -1)}+.${signature}`],
  ])('[CON-11.2] %s → null', (_name, value) => {
    expect(readState(value, SECRET)).toBeNull();
  });
});

describe('[CON-11.1] PKCE', () => {
  it('[CON-11.1] desafio é o SHA-256 do verificador em base64url', () => {
    const { verifier, challenge } = pkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
  });
});

describe('[CON-01.6] escopos faltantes', () => {
  it('[CON-01.6] todos concedidos → nada falta', () => {
    expect(missingScopes('TIKTOK', [...REQUIRED_SCOPES.TIKTOK, 'extra'])).toEqual([]);
  });

  it('[CON-01.6] lista só os que faltam, na ordem pedida', () => {
    expect(missingScopes('META_INSTAGRAM', ['instagram_basic'])).toEqual([
      'instagram_content_publish',
      'instagram_manage_insights',
    ]);
  });
});
