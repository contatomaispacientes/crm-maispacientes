import { type INestApplication, Logger } from '@nestjs/common';
import { RATE_LIMITS } from '@crmsociais/shared';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createThrottleApp } from '../throttle-app';

const BASE = '/api/v1/rl-test';
const IP = '203.0.113.10';
const EMAIL = 'dono@clinica.example';
const INVITE_TOKEN = 'token-de-convite-muito-secreto';

let app: INestApplication;
let redis: Redis;

interface Call {
  method?: 'get' | 'post';
  ip?: string;
  user?: string;
  body?: object;
}

function call(target: INestApplication, path: string, { method = 'post', ip = IP, user, body }: Call = {}) {
  const client = request(target.getHttpServer());
  // trust proxy cobre o loopback: o supertest faz o papel do proxy (ADR-010).
  const req = client[method](`${BASE}/${path}`).set('X-Forwarded-For', ip);
  if (user) req.set('x-test-user', user);
  return body ? req.send(body) : req;
}

/** Faz `limit` chamadas que devem passar e devolve a resposta da chamada seguinte. */
async function exhaust(limit: number, send: () => PromiseLike<request.Response>) {
  for (let i = 0; i < limit; i++) {
    const res = await send();
    expect(res.status, `chamada ${i + 1} de ${limit}`).toBeLessThan(300);
  }
  return send();
}

function expectLimited(res: request.Response, windowSeconds: number) {
  expect(res.status).toBe(429);
  expect(res.body.error.code).toBe('RATE_LIMITED');
  const retryAfter = Number(res.headers['retry-after']);
  expect(retryAfter).toBeGreaterThan(windowSeconds - 30);
  expect(retryAfter).toBeLessThanOrEqual(windowSeconds);
}

beforeAll(async () => {
  redis = new Redis(inject('redisUrl'));
  app = await createThrottleApp();
});

beforeEach(async () => {
  await redis.flushdb();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
});

describe('[FND-07.1] limites nomeados', () => {
  it('[FND-07.1] anonymous: 60/min por IP; outro IP não é afetado', async () => {
    const res = await exhaust(RATE_LIMITS.anonymous.limit, () => call(app, 'open', { method: 'get' }));
    expectLimited(res, 60);
    expect((await call(app, 'open', { method: 'get', ip: '203.0.113.11' })).status).toBe(200);
  });

  it('[FND-07.1] authenticated: 300/min por usuário, mesmo trocando de IP', async () => {
    let n = 0;
    const send = () => call(app, 'open', { method: 'get', user: 'u1', ip: `203.0.113.${(n++ % 200) + 1}` });
    expectLimited(await exhaust(RATE_LIMITS.authenticated.limit, send), 60);
    expect((await call(app, 'open', { method: 'get', user: 'u2' })).status).toBe(200);
  });

  it('[FND-07.1] auth: 5/min por IP + e-mail, sem diferenciar maiúsculas', async () => {
    const res = await exhaust(RATE_LIMITS.auth.limit, () => call(app, 'login', { body: { email: EMAIL } }));
    expectLimited(res, 60);
    expect((await call(app, 'login', { body: { email: EMAIL.toUpperCase() } })).status).toBe(429);
    expect((await call(app, 'login', { body: { email: 'outro@clinica.example' } })).status).toBe(201);
    expect((await call(app, 'login', { body: { email: EMAIL }, ip: '203.0.113.11' })).status).toBe(201);
  });

  it('[FND-07.1] auth sem e-mail nem sessão: 5/min por IP', async () => {
    expectLimited(await exhaust(RATE_LIMITS.auth.limit, () => call(app, 'login')), 60);
  });

  it('[FND-07.1] invite: 5/15 min por IP + token', async () => {
    const send = () => call(app, 'invite', { body: { token: INVITE_TOKEN } });
    expectLimited(await exhaust(RATE_LIMITS.invite.limit, send), 900);
    expect((await call(app, 'invite', { body: { token: 'outro-token' } })).status).toBe(201);
  });

  it('[FND-07.1] upload: 60/min por usuário + sub-conta', async () => {
    const send = () => call(app, 'locations/a/upload', { user: 'u1' });
    expectLimited(await exhaust(RATE_LIMITS.upload.limit, send), 60);
    expect((await call(app, 'locations/b/upload', { user: 'u1' })).status).toBe(201);
    expect((await call(app, 'locations/a/upload', { user: 'u2' })).status).toBe(201);
  });

  it('[CON-NF3] oauth: 20/min por IP + usuário; sem sessão, por IP', async () => {
    const send = () => call(app, 'oauth', { method: 'get', user: 'u1' });
    expectLimited(await exhaust(RATE_LIMITS.oauth.limit, send), 60);
    expect((await call(app, 'oauth', { method: 'get', user: 'u2' })).status).toBe(200);
    expect((await call(app, 'oauth', { method: 'get', user: 'u1', ip: '203.0.113.11' })).status).toBe(200);
    const anonymous = () => call(app, 'oauth', { method: 'get' });
    expectLimited(await exhaust(RATE_LIMITS.oauth.limit, anonymous), 60);
  });

  it('[CON-NF3] connect_invite: 30/15 min por IP, mesmo trocando o token', async () => {
    let n = 0;
    const send = () => call(app, 'connect-invite', { body: { token: `token-${n++}` } });
    expectLimited(await exhaust(RATE_LIMITS.connect_invite.limit, send), 900);
    expect((await call(app, 'connect-invite', { ip: '203.0.113.11' })).status).toBe(201);
  });

  it('[CON-NF3] rota com connect_invite e oauth: vale o que estourar primeiro', async () => {
    const send = () => call(app, 'connect-invite/oauth');
    expectLimited(await exhaust(RATE_LIMITS.oauth.limit, send), 60);
    // As 20 que passaram também contaram no connect_invite; a barrada no oauth, não (o guard para ali).
    const left = RATE_LIMITS.connect_invite.limit - RATE_LIMITS.oauth.limit;
    expectLimited(await exhaust(left, () => call(app, 'connect-invite')), 900);
  });

  it('[FND-07.1] limite específico soma ao geral: o anônimo por IP vale mesmo variando o e-mail', async () => {
    let n = 0;
    const send = () => call(app, 'login', { body: { email: `u${n++}@clinica.example` } });
    expectLimited(await exhaust(RATE_LIMITS.anonymous.limit, send), 60);
  });
});

describe('[FND-07.2] log do limite excedido', () => {
  it('[FND-07.2] registra o nome do limite e o rastreador em hash, sem dados pessoais', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn');
    await exhaust(RATE_LIMITS.auth.limit, () => call(app, 'login', { body: { email: EMAIL } }));

    const entries = warn.mock.calls
      .map(([entry]) => entry as { msg?: string })
      .filter((entry) => entry?.msg === 'rate_limited');
    expect(entries).toEqual([
      { msg: 'rate_limited', limit: 'auth', tracker: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/dono|clinica|203\.0\.113/);
  });

  it('[FND-07.2] as chaves no Redis não guardam e-mail nem token em claro', async () => {
    await call(app, 'login', { body: { email: EMAIL } });
    await call(app, 'invite', { body: { token: INVITE_TOKEN } });
    const keys = await redis.keys('rl:*');
    expect(keys.some((k) => k.startsWith('rl:auth:'))).toBe(true);
    expect(keys.some((k) => k.startsWith('rl:invite:'))).toBe(true);
    expect(keys.join(' ')).not.toMatch(/clinica|secreto/);
    for (const key of keys) expect(await redis.pttl(key)).toBeGreaterThan(0);
  });
});

describe('[FND-07.3] contadores no Redis', () => {
  it('[FND-07.3] duas instâncias da api compartilham o contador', async () => {
    const second = await createThrottleApp();
    try {
      let n = 0;
      const send = () => call(n++ % 2 ? second : app, 'login', { body: { email: EMAIL } });
      expectLimited(await exhaust(RATE_LIMITS.auth.limit, send), 60);
      expect((await call(app, 'login', { body: { email: EMAIL } })).status).toBe(429);
      expect((await call(second, 'login', { body: { email: EMAIL } })).status).toBe(429);
    } finally {
      await second.close();
    }
  });

  it('[FND-NF5] contadores sobrevivem a reinício da api', async () => {
    const first = await createThrottleApp();
    await exhaust(RATE_LIMITS.auth.limit, () => call(first, 'login', { body: { email: EMAIL } }));
    await first.close();

    const restarted = await createThrottleApp();
    try {
      expect((await call(restarted, 'login', { body: { email: EMAIL } })).status).toBe(429);
    } finally {
      await restarted.close();
    }
  });
});

describe('[FND-07.4] Redis fora', () => {
  // Redis próprio, para poder derrubá-lo sem afetar os outros testes.
  let own: StartedRedisContainer;
  let isolated: INestApplication;

  beforeAll(async () => {
    own = await new RedisContainer('redis:7-alpine').start();
    isolated = await createThrottleApp({ REDIS_URL: own.getConnectionUrl() });
    await own.stop();
  });

  afterAll(async () => {
    await isolated.close();
  });

  it.each(['login', 'invite'])('[FND-07.4] rota %s (auth/invite) responde 503', async (path) => {
    const res = await call(isolated, path, { body: { email: EMAIL, token: INVITE_TOKEN } });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
  });

  it.each([
    ['get', 'oauth'],
    ['post', 'connect-invite'],
    ['post', 'connect-invite/oauth'],
  ] as const)('[CON-NF3] %s %s responde 503 com o Redis fora', async (method, path) => {
    const res = await call(isolated, path, { method });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('[FND-07.4] rotas comuns seguem respondendo: anônima, autenticada e de upload', async () => {
    expect((await call(isolated, 'open', { method: 'get' })).status).toBe(200);
    expect((await call(isolated, 'open', { method: 'get', user: 'u1' })).status).toBe(200);
    expect((await call(isolated, 'locations/a/upload', { user: 'u1' })).status).toBe(201);
  });

  it('[FND-07.4] o health acusa a falha', async () => {
    const res = await request(isolated.getHttpServer()).get('/api/v1/health');
    expect(res.status).toBe(503);
    expect(res.body.checks.redis).toBe('error');
  });
});
