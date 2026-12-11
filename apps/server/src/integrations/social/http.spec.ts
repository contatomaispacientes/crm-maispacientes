import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appSecretProof, socialRequest } from './http';
import { ProviderTemporaryError } from './social-provider';

const CODE = 'codigo-de-autorizacao-secreto';
const TOKEN = 'token-de-acesso-secreto';
const SECRET = 'segredo-do-app';

const request = (overrides: Partial<Parameters<typeof socialRequest>[0]> = {}) =>
  socialRequest({
    provider: 'META_FACEBOOK',
    operation: 'exchange_code',
    url: `https://graph.facebook.com/oauth/access_token?code=${CODE}&access_token=${TOKEN}`,
    headers: { authorization: `Bearer ${TOKEN}` },
    ...overrides,
  });

const answer = (status: number, body: unknown) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })),
  );

const failure = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ProviderTemporaryError);
  return error as ProviderTemporaryError;
};

let logged: unknown[];

beforeEach(() => {
  logged = [];
  for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
    vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const expectNoSecrets = (value: unknown) => {
  const text = inspect(value, { depth: 10 });
  for (const secret of [CODE, TOKEN, SECRET]) expect(text).not.toContain(secret);
};

describe('[CON-11.5] chamada HTTP às redes', () => {
  it('[CON-11.5] devolve status e corpo, inclusive em 4xx, para o adapter classificar', async () => {
    answer(400, { error: { code: 190 } });
    await expect(request()).resolves.toMatchObject({
      status: 400,
      ok: false,
      body: { error: { code: 190 } },
    });
  });

  it('[CON-11.5] não loga URL, corpo nem cabeçalhos, no sucesso e na falha', async () => {
    answer(200, { access_token: TOKEN });
    await request({ method: 'POST', form: { client_secret: SECRET, code: CODE } });
    answer(503, { access_token: TOKEN });
    const error = await failure(request());

    expect(logged.length).toBeGreaterThan(0);
    expectNoSecrets(logged);
    expectNoSecrets(error);
  });

  it('[CON-11.5] erro de rede não carrega a mensagem original, que pode trazer a URL', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        throw new TypeError(`fetch failed ${url}`);
      }),
    );
    const error = await failure(request());
    expect(error.cause).toBeUndefined();
    expectNoSecrets(error);
    expectNoSecrets(logged);
  });

  it('[CON-NF2] envia formulário como application/x-www-form-urlencoded', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    await request({ method: 'POST', form: { code: 'a b' } });
    const init = fetchMock.mock.calls[0]![1];
    expect(init.method).toBe('POST');
    expect(String(init.body)).toBe('code=a+b');
  });

  it('[AGE-07.3] envia JSON com Content-Type próprio e bytes crus no PUT', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    await request({ method: 'POST', json: { publish_id: 'p1' } });
    const jsonInit = fetchMock.mock.calls[0]![1];
    expect(jsonInit.body).toBe('{"publish_id":"p1"}');
    expect((jsonInit.headers as Record<string, string>)['Content-Type']).toBe(
      'application/json; charset=UTF-8',
    );

    const bytes = new Uint8Array([1, 2, 3]);
    await request({ method: 'PUT', bytes, headers: { 'Content-Type': 'video/mp4' } });
    expect(fetchMock.mock.calls[1]![1].body).toBe(bytes);
  });

  it('[AGE-07.3] ignoreBody aceita sucesso sem JSON (upload em partes)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('ok', { status: 206 })),
    );
    await expect(request({ method: 'PUT', ignoreBody: true })).resolves.toMatchObject({
      status: 206,
      ok: true,
      body: null,
    });
  });

  it('[AGE-07.4] upload resumível: 308 de um servidor real volta com o Range, sem virar redirecionamento', async () => {
    const server = createServer((req, res) => {
      if (req.url === '/redirect') res.writeHead(302, { Location: 'http://127.0.0.1:1/' });
      else res.writeHead(308, { Range: 'bytes=0-262143' });
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const response = await request({ url: `http://127.0.0.1:${port}/`, method: 'PUT', resumable: true });
      expect(response).toMatchObject({ status: 308, ok: false, body: null });
      expect(response.headers?.get('range')).toBe('bytes=0-262143');
      // Sem `resumable`, o 308 continua recusado (nada de seguir redirecionamento com o token).
      await failure(request({ url: `http://127.0.0.1:${port}/`, method: 'PUT' }));
      // Redirecionamento de verdade não é seguido nem aceito no upload.
      await failure(request({ url: `http://127.0.0.1:${port}/redirect`, method: 'PUT', resumable: true }));
    } finally {
      server.close();
    }
  });

  it('[AGE-07.5] id inteiro acima de 2^53 volta como texto, sem perder dígitos', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"ids":[7451234567890123456],"n":5}')),
    );
    const { body } = await request({ keepLargeIntegers: true });
    expect(body).toEqual({ ids: ['7451234567890123456'], n: 5 });
  });

  it('[CON-05.2] timeout vira erro temporário', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
          }),
      ),
    );
    const error = await failure(request({ timeoutMs: 20 }));
    expect(error.kind).toBe('TIMEOUT');
    expectNoSecrets(error);
  });

  it.each([500, 502, 503])('[CON-05.2] HTTP %i vira erro temporário', async (status) => {
    answer(status, '<html>erro</html>');
    expect((await failure(request())).kind).toBe('SERVER_ERROR');
  });

  it('[CON-05.2] HTTP 429 vira erro temporário', async () => {
    answer(429, {});
    expect((await failure(request())).kind).toBe('RATE_LIMITED');
  });

  it('[CON-05.2] limite de uso informado no corpo (ex.: Meta com 400) vira erro temporário', async () => {
    answer(400, { error: { code: 4 } });
    const isRateLimit = (response: { body: unknown }) =>
      (response.body as { error?: { code?: number } }).error?.code === 4;
    expect((await failure(request({ isRateLimit }))).kind).toBe('RATE_LIMITED');
  });

  it('[CON-05.2] resposta 200 que não é JSON vira erro temporário', async () => {
    answer(200, '<html>manutenção</html>');
    expect((await failure(request())).kind).toBe('BAD_RESPONSE');
  });

  it('[CON-NF1] appsecret_proof é o HMAC-SHA256 do token com o segredo do app', () => {
    expect(appSecretProof(TOKEN, SECRET)).toBe(createHmac('sha256', SECRET).update(TOKEN).digest('hex'));
  });
});
