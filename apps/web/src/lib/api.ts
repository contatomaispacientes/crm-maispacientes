import { expireSession, refreshSession, session } from './auth';
import { parse, send, type Query, type RequestOptions } from './http';

export { ApiError } from './http';

/**
 * Cliente da API autenticada (FND-11.4). Em 401, renova a sessão uma vez e repete a chamada,
 * sem o usuário perceber; se a renovação falhar, encerra a sessão e o RequireAuth leva ao login
 * guardando a rota.
 */
export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return parse<T>(await authorizedFetch(path, options));
}

/**
 * A resposta crua, com a mesma renovação de sessão do `api` (para arquivos: CSV, PDF). Quem chama
 * confere `ok` e, em erro, usa `parse` para ter o `ApiError`.
 */
export async function authorizedFetch(path: string, options: RequestOptions = {}): Promise<Response> {
  const tokenUsed = session.getAccessToken();
  let res = await send(path, options, tokenUsed);

  if (await isSessionRefused(res)) {
    const current = session.getAccessToken();
    // Outra chamada já renovou enquanto esta estava no ar: basta repetir com o token novo.
    const renewed = current && current !== tokenUsed ? true : await refreshSession();
    if (renewed) res = await send(path, options, session.getAccessToken());
    if (!renewed || (await isSessionRefused(res))) expireSession();
  }

  return res;
}

/**
 * 401 de sessão. `TOTP_INVALID` também é 401, mas é o código digitado que está errado: renovar e
 * repetir contaria duas falhas no bloqueio (FND-03.7) e depois deslogaria a pessoa.
 */
async function isSessionRefused(res: Response): Promise<boolean> {
  if (res.status !== 401) return false;
  const body = (await res
    .clone()
    .json()
    .catch(() => undefined)) as { error?: { code?: string } } | undefined;
  return body?.error?.code !== 'TOTP_INVALID';
}

export const get = <T>(path: string, query?: Query, signal?: AbortSignal) => api<T>(path, { query, signal });
export const post = <T>(path: string, body?: unknown) => api<T>(path, { method: 'POST', body });
export const patch = <T>(path: string, body: unknown) => api<T>(path, { method: 'PATCH', body });
export const put = <T>(path: string, body: unknown) => api<T>(path, { method: 'PUT', body });
export const del = <T = void>(path: string) => api<T>(path, { method: 'DELETE' });
