import { vi } from 'vitest';

export interface MockRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  token: string | null;
  body: unknown;
}

type Handler = (req: MockRequest) => Response | Promise<Response>;

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const apiError = (status: number, code: string, message = 'Erro', details?: unknown) =>
  json({ error: { code, message, details } }, status);

/**
 * `fetch` falso da API: handlers por `"MÉTODO /caminho"` (sem o `/api/v1`). Rota sem handler
 * falha o teste com 501, para nada passar sem ser declarado. Guarda as chamadas feitas.
 */
export function mockApi(handlers: Record<string, Handler>) {
  const calls: MockRequest[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = init?.method ?? 'GET';
    const auth = new Headers(init?.headers).get('Authorization');
    const req: MockRequest = {
      method,
      path,
      query: url.searchParams,
      token: auth?.replace(/^Bearer /, '') ?? null,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(req);
    const handler = handlers[`${method} ${path}`];
    if (!handler) return apiError(501, 'NO_HANDLER', `${method} ${path} sem handler no teste`);
    return handler(req);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}
