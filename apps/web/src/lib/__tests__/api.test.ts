import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiError, json, mockApi } from '@/test/fetch-mock';
import { user } from '@/test/render';
import { get } from '@/lib/api';
import { bootstrapSession, REFRESH_LOCK, resetSessionForTests, session } from '@/lib/auth';
import { ApiError } from '@/lib/http';

const page = { items: [], page: 1, pageSize: 20, total: 0 };
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Web Locks falso: serializa por nome, como o navegador faz entre abas da mesma origem. */
function installFakeLocks() {
  const queues = new Map<string, Promise<unknown>>();
  const locks = {
    request: (name: string, callback: () => Promise<unknown>) => {
      const run = (queues.get(name) ?? Promise.resolve()).then(() => callback());
      queues.set(
        name,
        run.catch(() => undefined),
      );
      return run;
    },
  };
  Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
  return locks;
}

describe('lib/api', () => {
  beforeEach(() => {
    resetSessionForTests({ status: 'authenticated', user: user('OWNER'), token: 'old' });
  });

  afterEach(() => {
    delete (navigator as { locks?: unknown }).locks;
  });

  it('[FND-11.4] com o access vencido, renova e repete a chamada sem o usuário perceber', async () => {
    const { calls } = mockApi({
      'GET /locations': ({ token }) => (token === 'new' ? json(page) : apiError(401, 'UNAUTHORIZED')),
      'POST /auth/refresh': () => json({ accessToken: 'new' }),
    });

    await expect(get('/locations')).resolves.toEqual(page);

    expect(calls.map((call) => `${call.method} ${call.path} ${call.token}`)).toEqual([
      'GET /locations old',
      'POST /auth/refresh null',
      'GET /locations new',
    ]);
    expect(session.getState().status).toBe('authenticated');
  });

  it('[FND-11.4] várias chamadas com 401 ao mesmo tempo disparam uma única renovação na aba', async () => {
    const { calls } = mockApi({
      'GET /locations': ({ token }) => (token === 'new' ? json(page) : apiError(401, 'UNAUTHORIZED')),
      'POST /auth/refresh': async () => {
        await delay(10);
        return json({ accessToken: 'new' });
      },
    });

    await Promise.all([get('/locations'), get('/locations'), get('/locations')]);

    expect(calls.filter((call) => call.path === '/auth/refresh')).toHaveLength(1);
  });

  it('[FND-11.4] se a renovação falhar, encerra a sessão (o RequireAuth leva ao login)', async () => {
    mockApi({
      'GET /locations': () => apiError(401, 'UNAUTHORIZED'),
      'POST /auth/refresh': () => apiError(401, 'UNAUTHORIZED'),
    });

    await expect(get('/locations')).rejects.toBeInstanceOf(ApiError);

    expect(session.getState()).toMatchObject({ status: 'anonymous', user: null, expired: true });
    expect(session.getAccessToken()).toBeNull();
  });

  it('[FND-11.4] a renovação usa o Web Lock compartilhado entre abas', async () => {
    const locks = installFakeLocks();
    const request = vi.spyOn(locks, 'request');
    mockApi({
      'GET /locations': ({ token }) => (token === 'new' ? json(page) : apiError(401, 'UNAUTHORIZED')),
      'POST /auth/refresh': () => json({ accessToken: 'new' }),
    });

    await get('/locations');

    expect(request).toHaveBeenCalledWith(REFRESH_LOCK, expect.any(Function));
  });

  it('[FND-11.4] duas abas renovando ao mesmo tempo não apresentam o mesmo refresh duas vezes', async () => {
    installFakeLocks();

    // A API como no FND-02.4: o cookie é do navegador (compartilhado entre as abas) e gira a cada
    // renovação; apresentar um refresh já girado conta como reuso.
    let validRefresh = 1;
    let cookie = 1;
    let reused = false;
    let running = 0;
    let maxRunning = 0;
    mockApi({
      'GET /locations': ({ token }) =>
        token?.startsWith('access-') ? json(page) : apiError(401, 'UNAUTHORIZED'),
      'POST /auth/refresh': async () => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        const sent = cookie;
        await delay(15);
        running -= 1;
        if (sent !== validRefresh) {
          reused = true;
          return apiError(401, 'UNAUTHORIZED');
        }
        validRefresh += 1;
        cookie = validRefresh;
        return json({ accessToken: `access-${validRefresh}` });
      },
    });

    // Cada aba tem a própria cópia dos módulos (memória separada), como no navegador.
    async function openTab() {
      vi.resetModules();
      const auth = await import('@/lib/auth');
      const client = await import('@/lib/api');
      auth.resetSessionForTests({ status: 'authenticated', user: user('OWNER'), token: 'expired' });
      return { auth, client };
    }
    const tabA = await openTab();
    const tabB = await openTab();

    await Promise.all([tabA.client.get('/locations'), tabB.client.get('/locations')]);

    expect(reused).toBe(false);
    expect(maxRunning).toBe(1);
    expect(tabA.auth.session.getState().status).toBe('authenticated');
    expect(tabB.auth.session.getState().status).toBe('authenticated');
  });

  it('[FND-11.4] ao abrir o app, a sessão volta pelo cookie e o usuário vem de /auth/me', async () => {
    resetSessionForTests({ status: 'loading' });
    mockApi({
      'POST /auth/refresh': () => json({ accessToken: 'boot' }),
      'GET /auth/me': ({ token }) =>
        token === 'boot'
          ? json({ user: user('ADMIN'), agencyRole: 'ADMIN', totpEnabled: true, totpRequired: true })
          : apiError(401, 'UNAUTHORIZED'),
    });
    await expect(bootstrapSession()).resolves.toBe(true);

    expect(session.getState()).toMatchObject({ status: 'authenticated', user: { agencyRole: 'ADMIN' } });
  });

  it('[FND-11.4] o erro da API chega como ApiError com código, mensagem e detalhes', async () => {
    mockApi({
      'GET /locations': () =>
        json(
          { error: { code: 'VALIDATION_ERROR', message: 'Dados inválidos', details: [{ field: 'search' }] } },
          400,
        ),
    });

    const error = await get('/locations').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 400, code: 'VALIDATION_ERROR', message: 'Dados inválidos' });
  });
});
