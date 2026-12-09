import {
  ConnectInviteTokenSchema,
  type GrantCandidates,
  type OAuthStartResult,
  type PublicConnectedAccount,
  type PublicInvite,
  type SocialAuthProvider,
} from '@crmsociais/shared';
import { parse, send } from '@/lib/http';

const enc = encodeURIComponent;

/**
 * Rotas públicas do convite (design, API): sem sessão e sempre `POST` com o token no corpo, para
 * ele não ir à URL, ao log de acesso nem ao `Referer`.
 */
async function publicPost<T>(path: string, body: unknown): Promise<T> {
  return parse<T>(await send(path, { method: 'POST', body }, null));
}

export const publicInviteApi = {
  inspect: (token: string) => publicPost<PublicInvite>('/connect-invites/inspect', { token }),
  start: (token: string, provider: SocialAuthProvider) =>
    publicPost<OAuthStartResult>('/connect-invites/oauth/start', { token, provider }),
  candidates: (token: string, grantId: string) =>
    publicPost<GrantCandidates>(`/connect-invites/grants/${enc(grantId)}/candidates`, { token }),
  confirm: (token: string, grantId: string, externalIds: string[]) =>
    publicPost<PublicConnectedAccount[]>(`/connect-invites/grants/${enc(grantId)}/confirm`, {
      token,
      externalIds,
    }),
};

/** O token do convite fica só no `sessionStorage` desta aba (design, Front). */
export const INVITE_TOKEN_KEY = 'crm.connect.invite';

const isToken = (value: unknown): value is string =>
  ConnectInviteTokenSchema.safeParse({ token: value }).success;

/**
 * Lê o `#token=` do link, guarda na aba e devolve. Sem fragmento, usa o guardado (volta da rede).
 * Fragmento presente mas inválido conta como link inválido e apaga o que havia.
 */
export function takeInviteToken(hash: string): string | null {
  const fromHash = new URLSearchParams(hash.replace(/^#/, '')).get('token');
  if (fromHash !== null) {
    if (!isToken(fromHash)) {
      sessionStorage.removeItem(INVITE_TOKEN_KEY);
      return null;
    }
    sessionStorage.setItem(INVITE_TOKEN_KEY, fromHash);
    return fromHash;
  }
  return readInviteToken();
}

export function readInviteToken(): string | null {
  const stored = sessionStorage.getItem(INVITE_TOKEN_KEY);
  return isToken(stored) ? stored : null;
}

export const forgetInviteToken = () => sessionStorage.removeItem(INVITE_TOKEN_KEY);
