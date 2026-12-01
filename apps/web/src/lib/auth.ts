import { useSyncExternalStore } from 'react';
import type { AuthUser, MeResponse, RefreshResponse, TokenScope } from '@crmsociais/shared';
import { parse, send } from './http';

export type SessionStatus = 'loading' | 'authenticated' | 'anonymous';

export interface SessionState {
  status: SessionStatus;
  user: AuthUser | null;
  /** `totp_setup`: OWNER/ADMIN sem 2 etapas, só pode configurá-las (FND-03.3). */
  scope: TokenScope | null;
  /** A sessão caiu sozinha (refresh falhou): o login avisa. */
  expired: boolean;
}

const ANONYMOUS: SessionState = { status: 'anonymous', user: null, scope: null, expired: false };

let state: SessionState = { status: 'loading', user: null, scope: null, expired: false };
// Access token só em memória (design da spec 00, Front): nunca em localStorage.
let accessToken: string | null = null;
const listeners = new Set<() => void>();

function setState(next: SessionState) {
  state = next;
  listeners.forEach((listener) => listener());
}

export const session = {
  getState: () => state,
  getAccessToken: () => accessToken,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export function useSession(): SessionState {
  return useSyncExternalStore(session.subscribe, session.getState);
}

/** Sessão aberta pelo login, pelo código TOTP ou pela confirmação das 2 etapas. */
export function startSession(token: string, user: AuthUser, scope: TokenScope = 'full') {
  accessToken = token;
  setState({ status: 'authenticated', user, scope, expired: false });
}

/** A API recusou o token e a renovação não salvou: volta ao login guardando a rota (FND-11.4). */
export function expireSession() {
  accessToken = null;
  // A renovação que falhou já encerrou a sessão (e marcou `expired`): não apaga o aviso.
  if (state.status === 'authenticated') setState({ ...ANONYMOUS, expired: true });
}

export async function logout(): Promise<void> {
  try {
    await send('/auth/logout', { method: 'POST' }, accessToken);
  } finally {
    accessToken = null;
    setState(ANONYMOUS);
  }
}

let inflight: Promise<boolean> | null = null;

/**
 * Renova o access token pelo cookie. Chamadas simultâneas na aba dividem a mesma promessa, e
 * entre abas a renovação é serializada com Web Locks: duas abas renovando juntas apresentariam o
 * mesmo refresh duas vezes, e a API trata isso como reuso e derruba todas as sessões (FND-02.4).
 */
export function refreshSession(): Promise<boolean> {
  inflight ??= withCrossTabLock(doRefresh).finally(() => {
    inflight = null;
  });
  return inflight;
}

export const REFRESH_LOCK = 'crmsociais-auth-refresh';

async function doRefresh(): Promise<boolean> {
  try {
    const res = await send('/auth/refresh', { method: 'POST' }, null);
    const { accessToken: token } = await parse<RefreshResponse>(res);
    accessToken = token;
    // O refresh devolve só o token; na abertura do app, o usuário vem de /auth/me.
    if (state.status !== 'authenticated' || !state.user) {
      const me = await parse<MeResponse>(await send('/auth/me', {}, token));
      setState({ status: 'authenticated', user: me.user, scope: 'full', expired: false });
    }
    return true;
  } catch {
    accessToken = null;
    setState({ ...ANONYMOUS, expired: state.status === 'authenticated' });
    return false;
  }
}

function withCrossTabLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  return locks ? (locks.request(REFRESH_LOCK, fn) as Promise<T>) : fn();
}

/** Ao abrir o app, recupera a sessão pelo cookie de refresh. */
export function bootstrapSession(): Promise<boolean> {
  if (state.status !== 'loading') return Promise.resolve(state.status === 'authenticated');
  return refreshSession();
}

/** Só para testes. */
export function resetSessionForTests(next: Partial<SessionState> & { token?: string } = {}) {
  inflight = null;
  accessToken = next.token ?? null;
  state = {
    status: next.status ?? 'loading',
    user: next.user ?? null,
    scope: next.scope ?? (next.status === 'authenticated' ? 'full' : null),
    expired: next.expired ?? false,
  };
  listeners.forEach((listener) => listener());
}
