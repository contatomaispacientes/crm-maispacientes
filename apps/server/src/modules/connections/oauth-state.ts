/**
 * Regras puras do fluxo OAuth (design, Regra 1): `state` assinado, PKCE e escopos faltantes.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { REQUIRED_SCOPES, type SocialAuthProvider } from '@crmsociais/shared';

const FLOW_ID = /^[A-Za-z0-9_-]{22}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{43}$/;

/** 16 bytes aleatórios em base64url (22 caracteres): a chave do fluxo no Redis. */
export const newFlowId = () => randomBytes(16).toString('base64url');

const sign = (flowId: string, secret: string) =>
  createHmac('sha256', secret).update(`oauth-state:${flowId}`).digest();

/** `flowId.HMAC` (CON-11.1). O prazo e o uso único ficam no Redis. */
export const signState = (flowId: string, secret: string) =>
  `${flowId}.${sign(flowId, secret).toString('base64url')}`;

/** O `flowId` se a assinatura confere (em tempo constante); `null` em qualquer outro caso (CON-11.2). */
export function readState(state: string | undefined, secret: string): string | null {
  if (!state) return null;
  const [flowId, signature, ...rest] = state.split('.');
  if (rest.length > 0 || !flowId || !signature || !FLOW_ID.test(flowId) || !SIGNATURE.test(signature)) {
    return null;
  }
  // Compara o texto, não os bytes decodificados: o último caractere tem bits de sobra que o
  // decodificador ignora, e um state com eles trocados não é o que foi emitido.
  const given = Buffer.from(signature, 'utf8');
  const expected = Buffer.from(sign(flowId, secret).toString('base64url'), 'utf8');
  return given.length === expected.length && timingSafeEqual(given, expected) ? flowId : null;
}

/** PKCE S256 (TikTok e Google): o verificador fica no servidor, só o desafio vai à rede. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

/** Escopos pedidos que a pessoa não concedeu (CON-01.6), na ordem de `REQUIRED_SCOPES`. */
export const missingScopes = (provider: SocialAuthProvider, granted: readonly string[]) =>
  REQUIRED_SCOPES[provider].filter((scope) => !granted.includes(scope));
