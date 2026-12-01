import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import argon2 from 'argon2';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { hashPassword } from '../../src/common/security/password-hasher';
import type { AgencyRole, PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { superClient } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

const BASE = '/api/v1/auth';
const PASSWORD = 'uma-senha-longa-de-teste';
const DAY_MS = 24 * 60 * 60 * 1000;

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let passwordHash: string;
const agencyId = randomUUID();

interface UserOptions {
  agencyRole?: AgencyRole;
  active?: boolean;
  /** `false` = convite ainda não aceito (sem senha). */
  accepted?: boolean;
}

function createUser({ agencyRole = 'MEMBER', active = true, accepted = true }: UserOptions = {}) {
  return db.user.create({
    data: {
      agencyId,
      name: 'Pessoa de Teste',
      email: `${randomUUID()}@teste.local`,
      agencyRole,
      active,
      passwordHash: accepted ? passwordHash : null,
    },
  });
}

/** Um IP por chamada: o limite `auth` (IP + e-mail) não interfere no que não é teste dele. */
let ipCounter = 0;
const nextIp = () => {
  ipCounter += 1;
  return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
};

function post(path: string, { ip = nextIp() } = {}) {
  // trust proxy cobre o loopback: o supertest faz o papel do proxy (ADR-010).
  return request(app.getHttpServer()).post(`${BASE}/${path}`).set('X-Forwarded-For', ip);
}

const login = (email: string, password = PASSWORD, options?: { ip?: string }) =>
  post('login', options).send({ email, password });

const refresh = (cookie?: string) => {
  const req = post('refresh');
  return cookie ? req.set('Cookie', cookie) : req;
};

const logout = (accessToken: string, cookie?: string) => {
  const req = post('logout').set('Authorization', `Bearer ${accessToken}`);
  return cookie ? req.set('Cookie', cookie) : req;
};

const me = (accessToken: string) =>
  request(app.getHttpServer()).get(`${BASE}/me`).set('Authorization', `Bearer ${accessToken}`);

function setCookieHeader(res: request.Response): string {
  const header = res.headers['set-cookie'] as unknown as string[] | undefined;
  return header?.find((value) => value.startsWith('refresh_token=')) ?? '';
}

/** `refresh_token=<valor>`, pronto para o cabeçalho Cookie. */
const cookieOf = (res: request.Response) => setCookieHeader(res).split(';')[0]!;
const tokenOf = (res: request.Response) => cookieOf(res).slice('refresh_token='.length);

async function session(email: string) {
  const res = await login(email);
  expect(res.status).toBe(200);
  return { accessToken: res.body.accessToken as string, cookie: cookieOf(res) };
}

const activeTokens = (userId: string) => db.refreshToken.count({ where: { userId, revokedAt: null } });

async function failTimes(email: string, times: number) {
  for (let i = 0; i < times; i++) {
    const res = await login(email, 'senha-errada');
    expect(res.status, `falha ${i + 1}`).toBe(401);
  }
}

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
  passwordHash = await hashPassword(PASSWORD);
  await db.agency.create({ data: { id: agencyId, name: 'Agência do auth' } });
});

beforeEach(async () => {
  await redis.flushdb();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await app.close();
  await db.$disconnect();
  await redis.flushdb();
  redis.disconnect();
});

describe('[FND-02.1] POST /auth/login', () => {
  it('[FND-02.1] devolve access token de 15 min com os dados da sessão', async () => {
    const user = await createUser({ agencyRole: 'MEMBER' });
    const res = await login(user.email);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      accessToken: expect.any(String),
      user: { id: user.id, name: user.name, email: user.email, agencyRole: 'MEMBER' },
    });
    const payload = new JwtService().verify(res.body.accessToken, { secret: TEST_JWT_SECRET });
    expect(payload).toMatchObject({ sub: user.id, agencyId, agencyRole: 'MEMBER', scope: 'full' });
    expect(payload.exp - payload.iat).toBe(15 * 60);
  });

  it('[FND-02.1][FND-NF4] refresh só no cookie: HttpOnly, Secure, SameSite=Strict, caminho do auth, 7 dias', async () => {
    const user = await createUser();
    const res = await login(user.email);

    const attributes = setCookieHeader(res)
      .split(';')
      .map((part) => part.trim());
    expect(attributes).toEqual(
      expect.arrayContaining([
        'HttpOnly',
        'Secure',
        'SameSite=Strict',
        'Path=/api/v1/auth',
        'Max-Age=604800',
      ]),
    );
    expect(attributes.some((part) => part.startsWith('Domain='))).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain(tokenOf(res));
  });

  it('[FND-02.1] o banco guarda só o HMAC do refresh, com validade de 7 dias, e o último login', async () => {
    const user = await createUser();
    const before = Date.now();
    const res = await login(user.email);

    const rows = await db.refreshToken.findMany({ where: { userId: user.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0]!.tokenHash).not.toContain(tokenOf(res));
    expect(rows[0]!.expiresAt.getTime()).toBeGreaterThan(before + 7 * DAY_MS - 60_000);
    expect(rows[0]!.expiresAt.getTime()).toBeLessThan(Date.now() + 7 * DAY_MS + 60_000);
    const updated = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(updated.lastLoginAt!.getTime()).toBeGreaterThan(before - 60_000);
  });

  it('[FND-02.1] e-mail com maiúsculas e espaços entra na mesma conta', async () => {
    const user = await createUser();
    const res = await login(`  ${user.email.toUpperCase()} `);
    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(user.id);
  });

  it('[FND-08.1] campo a mais no corpo → 400 VALIDATION_ERROR', async () => {
    const res = await post('login').send({ email: 'a@teste.local', password: 'x', agencyRole: 'OWNER' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('[FND-02.2] credenciais recusadas', () => {
  const REFUSED = { error: { code: 'INVALID_CREDENTIALS', message: 'E-mail ou senha inválidos' } };

  it('[FND-02.2] senha errada, e-mail inexistente, inativo e convite pendente: mesma resposta', async () => {
    const [valid, inactive, pending] = await Promise.all([
      createUser(),
      createUser({ active: false }),
      createUser({ accepted: false }),
    ]);
    const attempts = [
      login(valid.email, 'senha-errada'),
      login(`${randomUUID()}@teste.local`),
      login(inactive.email),
      login(pending.email),
    ];
    for (const res of await Promise.all(attempts)) {
      expect(res.status).toBe(401);
      expect(res.body).toEqual(REFUSED);
      expect(res.headers['set-cookie']).toBeUndefined();
    }
    expect(await db.refreshToken.count({ where: { userId: { in: [inactive.id, pending.id] } } })).toBe(0);
  });

  it('[FND-02.2][FND-NF2] sem conta ou sem senha, o argon2id roda mesmo assim (tempo constante)', async () => {
    const pending = await createUser({ accepted: false });
    const verify = vi.spyOn(argon2, 'verify');

    await login(`${randomUUID()}@teste.local`);
    await login(pending.email);

    expect(verify).toHaveBeenCalledTimes(2);
    for (const [hash] of verify.mock.calls) expect(hash).toMatch(/^\$argon2id\$/);
  });
});

describe('[FND-02.5] bloqueio por tentativas', () => {
  it('[FND-02.5] 10 falhas bloqueiam por 15 min, mesmo com a senha certa e de outro IP', async () => {
    const user = await createUser();
    await failTimes(user.email, 10);

    const res = await login(user.email.toUpperCase());
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('ACCOUNT_LOCKED');
    expect(res.body.error.details).toEqual({ retryAfterMinutes: 15 });
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('[FND-02.5] e-mail sem conta também é bloqueado, e a tabela não guarda o e-mail', async () => {
    const email = `${randomUUID()}@teste.local`;
    await db.authLockout.deleteMany();
    await failTimes(email, 10);

    expect((await login(email)).body.error.code).toBe('ACCOUNT_LOCKED');
    const rows = await db.authLockout.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.emailHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('[FND-02.5] login certo zera o contador', async () => {
    const user = await createUser();
    await failTimes(user.email, 9);
    expect((await login(user.email)).status).toBe(200);
    await failTimes(user.email, 9);
    expect((await login(user.email)).status).toBe(200);
  });

  it('[FND-02.5] falhas fora da janela de 15 min não somam', async () => {
    const user = await createUser();
    await db.authLockout.deleteMany();
    await failTimes(user.email, 9);
    await db.authLockout.updateMany({ data: { windowStartedAt: new Date(Date.now() - 16 * 60_000) } });

    await failTimes(user.email, 9);
    expect((await login(user.email)).status).toBe(200);
  });

  it('[FND-02.5] passado o bloqueio, a senha certa volta a entrar', async () => {
    const user = await createUser();
    await db.authLockout.deleteMany();
    await failTimes(user.email, 10);
    await db.authLockout.updateMany({ data: { lockedUntil: new Date(Date.now() - 1_000) } });

    expect((await login(user.email)).status).toBe(200);
  });

  it('[FND-NF5] o bloqueio sobrevive ao reinício da api', async () => {
    const user = await createUser();
    await failTimes(user.email, 10);

    // Fecha antes de subir a outra: o nestjs-cls zera um estado global ao fechar uma api.
    await app.close();
    await redis.flushdb(); // o bloqueio não depende do Redis
    app = await createTestApi();
    await whenRedisReady(app.get(REDIS));

    const res = await login(user.email);
    expect(res.body.error.code).toBe('ACCOUNT_LOCKED');
  });
});

describe('[FND-02.3] POST /auth/refresh', () => {
  it('[FND-02.3] emite um par novo e revoga o refresh usado', async () => {
    const user = await createUser();
    const first = await session(user.email);

    const res = await refresh(first.cookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ accessToken: expect.any(String) });
    expect(cookieOf(res)).not.toBe(first.cookie);
    expect(setCookieHeader(res)).toMatch(/HttpOnly.*Secure.*SameSite=Strict/);
    expect((await me(res.body.accessToken)).status).toBe(200);
    expect(await activeTokens(user.id)).toBe(1);
    expect((await refresh(cookieOf(res))).status).toBe(200);
  });

  it('[FND-02.3] o access novo reflete o papel atual do usuário', async () => {
    const user = await createUser();
    const { cookie } = await session(user.email);
    await db.user.update({
      where: { id: user.id },
      data: { agencyRole: 'ADMIN', totpEnabledAt: new Date() },
    });

    const res = await refresh(cookie);
    expect(new JwtService().decode(res.body.accessToken)).toMatchObject({ agencyRole: 'ADMIN' });
  });

  it.each([
    ['sem cookie', undefined],
    ['token desconhecido', 'refresh_token=token-que-nunca-existiu'],
    ['cookie malformado', 'refresh_token=%E0%A4%A'],
  ])('[FND-02.3] %s → 401 UNAUTHORIZED', async (_name, cookie) => {
    const res = await refresh(cookie);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it.each([
    ['expirado', { expiresAt: new Date(Date.now() - 1_000) }],
    ['parado há mais de 7 dias', { lastUsedAt: new Date(Date.now() - 8 * DAY_MS) }],
  ])('[FND-02.3] refresh %s → 401 e o cookie é limpo', async (_name, data) => {
    const user = await createUser();
    const { cookie } = await session(user.email);
    await db.refreshToken.updateMany({ where: { userId: user.id }, data });

    const res = await refresh(cookie);
    expect(res.status).toBe(401);
    expect(setCookieHeader(res)).toMatch(/^refresh_token=;.*Expires=Thu, 01 Jan 1970/);
  });

  it('[FND-02.3] usuário desativado não renova', async () => {
    const user = await createUser();
    const { cookie } = await session(user.email);
    await db.user.update({ where: { id: user.id }, data: { active: false } });

    expect((await refresh(cookie)).status).toBe(401);
  });
});

describe('[FND-02.4] reuso de refresh revogado', () => {
  it('[FND-02.4] revoga todos os refresh do usuário, e só dele', async () => {
    const user = await createUser();
    const bystander = await createUser();
    const stolen = await session(user.email);
    const otherDevice = await session(user.email);
    await session(bystander.email);
    const rotated = await refresh(stolen.cookie);

    const res = await refresh(stolen.cookie);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
    expect(await activeTokens(user.id)).toBe(0);
    expect((await refresh(cookieOf(rotated))).status).toBe(401);
    expect((await refresh(otherDevice.cookie)).status).toBe(401);
    expect(await activeTokens(bystander.id)).toBe(1);
  });

  it('[FND-02.4] duas renovações simultâneas do mesmo refresh: uma passa e a sessão toda cai', async () => {
    const user = await createUser();
    const { cookie } = await session(user.email);

    const results = await Promise.all([refresh(cookie), refresh(cookie)]);

    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(await activeTokens(user.id)).toBe(0);
  });
});

describe('[FND-02.7] POST /auth/logout', () => {
  it('[FND-02.7] revoga o refresh atual, limpa o cookie e preserva as outras sessões', async () => {
    const user = await createUser();
    const current = await session(user.email);
    const otherDevice = await session(user.email);

    const res = await logout(current.accessToken, current.cookie);

    expect(res.status).toBe(204);
    expect(setCookieHeader(res)).toMatch(/^refresh_token=;.*Path=\/api\/v1\/auth.*Expires=Thu, 01 Jan 1970/);
    expect(await activeTokens(user.id)).toBe(1);
    expect((await refresh(otherDevice.cookie)).status).toBe(200);
  });

  it('[FND-02.7] sem cookie também responde 204', async () => {
    const user = await createUser();
    const { accessToken } = await session(user.email);
    expect((await logout(accessToken)).status).toBe(204);
  });

  it('[FND-02.7] não revoga o refresh de outro usuário', async () => {
    const [mine, theirs] = await Promise.all([createUser(), createUser()]);
    const me_ = await session(mine.email);
    const them = await session(theirs.email);

    expect((await logout(me_.accessToken, them.cookie)).status).toBe(204);
    expect(await activeTokens(theirs.id)).toBe(1);
  });
});

describe('[FND-02.6] GET /auth/me', () => {
  it.each([
    ['OWNER', true],
    ['ADMIN', true],
    ['MEMBER', false],
  ] as const)('[FND-02.6] devolve o usuário autenticado (%s)', async (agencyRole, totpRequired) => {
    const user = await createUser({ agencyRole });
    // OWNER e ADMIN sem 2 etapas recebem o token de configuração, que também abre o /me.
    const accessToken = (await login(user.email)).body.accessToken as string;

    const res = await me(accessToken);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      user: { id: user.id, name: user.name, email: user.email, agencyRole },
      agencyRole,
      totpEnabled: false,
      totpRequired,
    });
  });

  it('[FND-02.6] usuário desativado depois do login → 401', async () => {
    const user = await createUser();
    const { accessToken } = await session(user.email);
    await db.user.update({ where: { id: user.id }, data: { active: false } });

    expect((await me(accessToken)).status).toBe(401);
  });
});

describe('[FND-07.1] limite auth nas rotas de autenticação', () => {
  it('[FND-07.1] login: a 6ª tentativa do mesmo IP e e-mail no minuto → 429 RATE_LIMITED', async () => {
    const email = `${randomUUID()}@teste.local`;
    const ip = nextIp();
    for (let i = 0; i < 5; i++) expect((await login(email, 'errada', { ip })).status).toBe(401);

    const res = await login(email, 'errada', { ip });
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('[FND-07.1] refresh: a 6ª chamada do mesmo IP no minuto → 429 sem limpar o cookie', async () => {
    const ip = nextIp();
    for (let i = 0; i < 5; i++) expect((await post('refresh', { ip })).status).toBe(401);

    const res = await post('refresh', { ip });
    expect(res.status).toBe(429);
    expect(res.headers['set-cookie']).toBeUndefined();
  });
});
