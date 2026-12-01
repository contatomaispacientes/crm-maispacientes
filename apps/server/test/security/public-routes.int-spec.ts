import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { RATE_LIMITS } from '@crmsociais/shared';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { listRoutes } from '../routes';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

/** Lista fechada do design (Regra 12). Uma rota nova só vira pública mudando o design. */
const DESIGN_PUBLIC_ROUTES = [
  'POST /auth/login',
  'POST /auth/login/totp',
  'POST /auth/refresh',
  'POST /invites/inspect',
  'POST /invites/accept',
  'GET /health',
  'GET /health/scheduler',
];

/** As da lista que já existem. Cada tarefa que criar uma das outras a acrescenta aqui. */
const IMPLEMENTED_PUBLIC_ROUTES = ['GET /health', 'POST /auth/login', 'POST /auth/refresh'];

let app: INestApplication;
let redis: Redis;

const http = () => request(app.getHttpServer());
const me = (token?: string) => {
  const req = http().get('/api/v1/auth/me');
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
};

const claims = () => ({ sub: randomUUID(), agencyId: randomUUID(), agencyRole: 'OWNER', scope: 'full' });
const sign = (payload: object, secret = TEST_JWT_SECRET, expiresIn = 900) =>
  new JwtService().sign(payload, { secret, expiresIn });

beforeAll(async () => {
  redis = new Redis(inject('redisUrl'));
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
});

beforeEach(async () => {
  await redis.flushdb();
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
});

describe('[FND-02.6] toda rota exige autenticação', () => {
  it('[FND-02.6] as rotas @Public() registradas são a lista fechada do design', () => {
    const registered = listRoutes(app)
      .filter((route) => route.isPublic)
      .map((route) => `${route.method} ${route.path}`);
    expect(registered.sort()).toEqual([...IMPLEMENTED_PUBLIC_ROUTES].sort());
    for (const route of registered) expect(DESIGN_PUBLIC_ROUTES).toContain(route);
  });

  it('[FND-02.6] toda rota não pública responde 401 sem token', async () => {
    const guarded = listRoutes(app).filter((route) => !route.isPublic);
    expect(guarded.map((r) => `${r.method} ${r.path}`)).toEqual(
      expect.arrayContaining(['GET /auth/me', 'POST /auth/logout']),
    );
    for (const route of guarded) {
      const url = `/api/v1${route.path.replace(/:[^/]+/g, randomUUID())}`;
      const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
      const res = await http()[method](url);
      expect(res.status, `${route.method} ${route.path}`).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    }
  });

  it.each([
    ['outro segredo', () => sign(claims(), 'outro-segredo-de-jwt-com-32-caracteres')],
    ['expirado', () => sign(claims(), TEST_JWT_SECRET, -10)],
    [
      'sem assinatura (alg none)',
      () => {
        const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
        return `${part({ alg: 'none', typ: 'JWT' })}.${part(claims())}.`;
      },
    ],
    ['sem escopo (ex.: challenge do TOTP)', () => sign({ sub: randomUUID(), purpose: 'totp' })],
    ['escopo totp_setup', () => sign({ ...claims(), scope: 'totp_setup' })],
    ['papel desconhecido', () => sign({ ...claims(), agencyRole: 'ROOT' })],
    ['texto qualquer', () => 'nao-e-um-jwt'],
  ])('[FND-02.6] token %s → 401', async (_name, token) => {
    const res = await me(token());
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('[FND-07.1] chamada sem token a rota protegida também conta no limite anônimo', async () => {
    for (let i = 0; i < RATE_LIMITS.anonymous.limit; i++) {
      expect((await me()).status).toBe(401);
    }
    const res = await me('token-invalido');
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });
});
