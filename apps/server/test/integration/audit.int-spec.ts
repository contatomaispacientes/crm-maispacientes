import { createHmac, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { hashPassword } from '../../src/common/security/password-hasher';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { AuditService } from '../../src/modules/audit/audit.service';
import { base32Decode, currentStep, hotp, newTotpSecret } from '../../src/modules/auth/totp';
import { superClient } from '../db';
import { createTestApi, TEST_JWT_SECRET, TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

const PASSWORD = 'uma-senha-longa-de-teste';
const WRONG_PASSWORD = 'senha-errada-que-nao-pode-vazar';
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let passwordHash: string;

interface UserOptions {
  agencyId?: string;
  agencyRole?: 'OWNER' | 'ADMIN' | 'MEMBER';
  active?: boolean;
  accepted?: boolean;
  totp?: boolean;
}

async function newAgency() {
  const id = randomUUID();
  await db.agency.create({ data: { id, name: `Agência ${id}` } });
  return id;
}

let defaultAgency: string;

async function createUser({
  agencyId = defaultAgency,
  agencyRole = 'MEMBER',
  active = true,
  accepted = true,
  totp = false,
}: UserOptions = {}) {
  const secret = newTotpSecret();
  const user = await db.user.create({
    data: {
      agencyId,
      name: `Pessoa ${randomUUID().slice(0, 8)}`,
      email: `${randomUUID()}@teste.local`,
      agencyRole,
      active,
      passwordHash: accepted ? passwordHash : null,
      ...(totp && { totpSecret: cipher.encrypt(secret), totpEnabledAt: new Date() }),
    },
  });
  return { ...user, secret };
}

const codeFor = (secret: string, offset = 0) => hotp(base32Decode(secret), currentStep() + offset);
function wrongCode(secret: string): string {
  const near = [-2, -1, 0, 1, 2].map((offset) => codeFor(secret, offset));
  return ['000000', '111111', '222222', '333333', '444444', '555555'].find((c) => !near.includes(c))!;
}

let ipCounter = 0;
const nextIp = () => {
  ipCounter += 1;
  return `10.9.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
};

function post(path: string, { ip = nextIp(), token }: { ip?: string; token?: string } = {}) {
  const req = request(app.getHttpServer()).post(`/api/v1/auth/${path}`).set('X-Forwarded-For', ip);
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
}
const login = (email: string, password = PASSWORD, ip?: string) =>
  post('login', { ...(ip && { ip }) }).send({ email, password });

const cookieOf = (res: request.Response) =>
  (res.headers['set-cookie'] as unknown as string[])
    .find((c) => c.startsWith('refresh_token='))!
    .split(';')[0]!;

const logsOf = (userId: string) =>
  db.auditLog.findMany({ where: { userId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const actionsOf = async (userId: string) => (await logsOf(userId)).map((row) => row.action);

const accessFor = (user: { id: string; agencyId: string; agencyRole: string }) =>
  new JwtService().sign(
    { sub: user.id, agencyId: user.agencyId, agencyRole: user.agencyRole, scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );

function listLogs(token: string, query: Record<string, string | number> = {}) {
  return request(app.getHttpServer())
    .get('/api/v1/audit-logs')
    .query(query)
    .set('Authorization', `Bearer ${token}`);
}

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
  passwordHash = await hashPassword(PASSWORD);
  defaultAgency = await newAgency();
});

beforeEach(async () => {
  await redis.flushdb();
  await db.authLockout.deleteMany();
});

afterAll(async () => {
  await app.close();
  await db.$disconnect();
  await redis.flushdb();
  redis.disconnect();
});

describe('[FND-10.1] eventos de autenticação', () => {
  it('[FND-10.1] login com sucesso, com o IP em HMAC', async () => {
    const user = await createUser();
    const ip = nextIp();
    expect((await login(user.email, PASSWORD, ip)).status).toBe(200);

    const [row, ...rest] = await logsOf(user.id);
    expect(rest).toHaveLength(0);
    expect(row).toMatchObject({
      agencyId: user.agencyId,
      locationId: null,
      action: 'auth.login',
      entity: 'user',
      entityId: user.id,
      data: { twoFactor: false },
    });
    const secret = testEnv().HASH_SECRET!;
    expect(row!.ipHash).toBe(createHmac('sha256', secret).update(`ip:${ip}`).digest('hex'));
  });

  it.each([
    ['WRONG_PASSWORD', {}, WRONG_PASSWORD],
    ['INACTIVE', { active: false }, PASSWORD],
    ['INVITE_PENDING', { accepted: false }, PASSWORD],
  ] as const)('[FND-10.1] falha de login (%s)', async (reason, options, password) => {
    const user = await createUser(options);
    expect((await login(user.email, password)).status).toBe(401);

    const rows = await logsOf(user.id);
    expect(rows.map((r) => [r.action, r.data])).toEqual([['auth.login_failed', { reason }]]);
  });

  it('[FND-10.1] e-mail sem conta não vira linha de auditoria; vai só para o log, sem o e-mail', async () => {
    const before = await db.auditLog.count();
    const warn = vi.spyOn((await import('@nestjs/common')).Logger.prototype, 'warn');
    const email = `${randomUUID()}@teste.local`;

    expect((await login(email)).status).toBe(401);

    expect(await db.auditLog.count()).toBe(before);
    expect(warn).toHaveBeenCalledWith({ msg: 'auth.login_failed', reason: 'UNKNOWN_EMAIL' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(email);
    warn.mockRestore();
  });

  it('[FND-10.1] com 2 etapas, o login só é registrado depois do código', async () => {
    const user = await createUser({ totp: true });
    const { challengeToken } = (await login(user.email)).body;
    expect(await actionsOf(user.id)).toEqual([]);

    await post('login/totp').send({ challengeToken, code: wrongCode(user.secret) });
    await post('login/totp').send({ challengeToken, code: codeFor(user.secret) });

    const rows = await logsOf(user.id);
    expect(rows.map((r) => [r.action, r.data])).toEqual([
      ['auth.login_failed', { reason: 'WRONG_TOTP_CODE' }],
      ['auth.login', { twoFactor: true }],
    ]);
    expect(rows.every((r) => r.ipHash)).toBe(true);
  });

  it('[FND-10.1] OWNER sem 2 etapas: ativação e depois o login, na configuração', async () => {
    const user = await createUser({ agencyRole: 'OWNER' });
    const token = (await login(user.email)).body.accessToken as string;
    expect(await actionsOf(user.id)).toEqual([]);

    const { secret } = (await post('totp/setup', { token })).body;
    expect((await post('totp/confirm', { token }).send({ code: codeFor(secret) })).status).toBe(200);

    expect(await actionsOf(user.id)).toEqual(['auth.totp_enabled', 'auth.login']);
  });

  it('[FND-10.1] MEMBER ativa e desativa dentro da sessão, sem novo login nem logout', async () => {
    const user = await createUser();
    const res = await login(user.email);
    const token = res.body.accessToken as string;
    const { secret } = (await post('totp/setup', { token })).body;
    const confirmed = await post('totp/confirm', { token })
      .set('Cookie', cookieOf(res))
      .send({ code: codeFor(secret, -1) });
    expect(confirmed.status).toBe(200);
    expect((await post('totp/disable', { token }).send({ code: codeFor(secret) })).status).toBe(204);

    expect(await actionsOf(user.id)).toEqual(['auth.login', 'auth.totp_enabled', 'auth.totp_disabled']);
  });

  it('[FND-10.1] logout', async () => {
    const user = await createUser();
    const res = await login(user.email);
    await post('logout', { token: res.body.accessToken }).set('Cookie', cookieOf(res));

    expect(await actionsOf(user.id)).toEqual(['auth.login', 'auth.logout']);
  });

  it('[FND-10.1][FND-02.4] reuso de refresh', async () => {
    const user = await createUser();
    const cookie = cookieOf(await login(user.email));
    await post('refresh').set('Cookie', cookie);

    expect((await post('refresh').set('Cookie', cookie)).status).toBe(401);

    const rows = await logsOf(user.id);
    expect(rows.map((r) => r.action)).toEqual(['auth.login', 'auth.refresh_reuse']);
    expect(rows[1]).toMatchObject({ agencyId: user.agencyId, entity: 'user', entityId: user.id });
  });
});

describe('[FND-10.3] o que fica gravado', () => {
  it('[FND-10.3] nenhuma linha tem senha, token, segredo, código, e-mail ou IP em claro', async () => {
    const agencyId = await newAgency();
    const user = await createUser({ agencyId, agencyRole: 'OWNER' });
    const ip = nextIp();
    await login(user.email, WRONG_PASSWORD, ip);
    const token = (await login(user.email, PASSWORD, ip)).body.accessToken as string;
    const { secret } = (await post('totp/setup', { token })).body;
    const code = codeFor(secret);
    const session = await post('totp/confirm', { token, ip }).send({ code });
    const cookie = cookieOf(session);
    await post('refresh').set('Cookie', cookie);
    await post('refresh').set('Cookie', cookie);
    const saved = await db.user.findUniqueOrThrow({ where: { id: user.id } });

    const rows = await db.auditLog.findMany({ where: { agencyId } });
    expect(rows.length).toBeGreaterThanOrEqual(4);
    const dump = JSON.stringify(rows);
    for (const leak of [
      PASSWORD,
      WRONG_PASSWORD,
      secret as string,
      saved.totpSecret!,
      saved.passwordHash!,
      `"${code}"`,
      token,
      session.body.accessToken as string,
      cookie.split('=')[1]!,
      user.email,
      ip,
    ]) {
      expect(dump).not.toContain(leak);
    }
  });

  it('[FND-10.3] record() mascara o que um chamador passar por engano', async () => {
    const agencyId = await newAgency();
    const entityId = randomUUID();

    await runInTenant({ agencyId }, () =>
      app.get(AuditService).record({
        action: 'user.invited',
        entity: 'user',
        entityId,
        data: { email: 'gabriel@dominio.com', password: 'x', after: { token: 'y', name: 'Ana' } },
      }),
    );

    const row = await db.auditLog.findFirstOrThrow({ where: { entityId } });
    expect(row.data).toEqual({ email: 'g***@d***.com', after: { name: 'Ana' } });
    expect(row).toMatchObject({ agencyId, userId: null, ipHash: null });
  });

  it('[FND-10.1] record() lê agência, sub-conta e usuário do contexto', async () => {
    const [agencyId, locationId, userId, entityId] = [
      await newAgency(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];

    await runInTenant({ agencyId, locationId, userId }, () =>
      app.get(AuditService).record({ action: 'asset.uploaded', entity: 'asset', entityId }),
    );

    expect(await db.auditLog.findFirstOrThrow({ where: { entityId } })).toMatchObject({
      agencyId,
      locationId,
      userId,
      data: null,
    });
  });

  it('[FND-10.1] record() sem agência no contexto é erro, não uma linha perdida', async () => {
    await expect(
      app.get(AuditService).record({ action: 'auth.login', entity: 'user', entityId: randomUUID() }),
    ).rejects.toThrow(/agência/);
  });
});

describe('[FND-10.2] GET /audit-logs', () => {
  let agencyId: string;
  let token: string;
  let ana: { id: string; name: string };
  let bruno: { id: string; name: string };
  const locationId = randomUUID();

  /** Horas em São Paulo (UTC-3). */
  const at = (local: string) => new Date(`${local}-03:00`);

  beforeAll(async () => {
    agencyId = await newAgency();
    const admin = await createUser({ agencyId, agencyRole: 'ADMIN' });
    token = accessFor(admin);
    ana = await createUser({ agencyId });
    bruno = await createUser({ agencyId });
    const row = (when: string, action: string, userId: string | null, extra: object = {}) => ({
      agencyId,
      userId,
      action,
      entity: 'user',
      createdAt: at(when),
      ipHash: 'hash-que-nao-sai',
      ...extra,
    });
    await db.auditLog.createMany({
      data: [
        row('2026-03-09T23:59:59.999', 'auth.login', ana.id),
        row('2026-03-10T00:00:00.000', 'auth.logout', ana.id),
        row('2026-03-10T23:59:59.999', 'auth.login', bruno.id, { locationId }),
        row('2026-03-11T00:00:00.000', 'auth.login_failed', bruno.id, { data: { reason: 'INACTIVE' } }),
        row('2026-03-12T12:00:00.000', 'location.created', null, { locationId, entity: 'location' }),
      ],
    });
  });

  const whenOf = (res: request.Response) =>
    (res.body.items as { createdAt: string }[]).map((item) => item.createdAt);

  it('[FND-10.2] mais recentes primeiro, paginado, com o nome do autor e sem o ipHash', async () => {
    const res = await listLogs(token);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ page: 1, pageSize: 20, total: 5 });
    expect(whenOf(res)).toEqual([...whenOf(res)].sort().reverse());
    expect(res.body.items[1]).toEqual({
      id: expect.any(String),
      action: 'auth.login_failed',
      entity: 'user',
      entityId: null,
      locationId: null,
      userId: bruno.id,
      userName: bruno.name,
      data: { reason: 'INACTIVE' },
      createdAt: at('2026-03-11T00:00:00.000').toISOString(),
    });
    expect(res.body.items[0]).toMatchObject({ userId: null, userName: null });
    expect(JSON.stringify(res.body)).not.toContain('hash-que-nao-sai');
  });

  it('[FND-10.2] pagina', async () => {
    const res = await listLogs(token, { page: 2, pageSize: 2 });
    expect(res.body).toMatchObject({ page: 2, pageSize: 2, total: 5 });
    expect(whenOf(res)).toEqual([
      at('2026-03-10T23:59:59.999').toISOString(),
      at('2026-03-10T00:00:00.000').toISOString(),
    ]);
  });

  it('[FND-10.2] período em dias de São Paulo, com as duas pontas inclusivas', async () => {
    const day = await listLogs(token, { from: '2026-03-10', to: '2026-03-10' });
    expect(whenOf(day)).toEqual([
      at('2026-03-10T23:59:59.999').toISOString(),
      at('2026-03-10T00:00:00.000').toISOString(),
    ]);
    expect((await listLogs(token, { from: '2026-03-11' })).body.total).toBe(2);
    expect((await listLogs(token, { to: '2026-03-09' })).body.total).toBe(1);
  });

  it('[FND-10.2] filtra por sub-conta, usuário e ação, combinados', async () => {
    expect((await listLogs(token, { locationId })).body.total).toBe(2);
    expect((await listLogs(token, { userId: ana.id })).body.total).toBe(2);
    expect((await listLogs(token, { action: 'auth.login' })).body.total).toBe(2);
    const combined = await listLogs(token, { action: 'auth.login', userId: bruno.id, locationId });
    expect(combined.body.total).toBe(1);
    expect(combined.body.items[0]).toMatchObject({ userName: bruno.name, locationId });
  });

  it.each<[string, Record<string, string>]>([
    ['campo desconhecido', { orderBy: 'ip_hash' }],
    ['userId que não é uuid', { userId: "' OR 1=1 --" }],
    ['ação fora do formato', { action: 'auth.login; DROP TABLE x' }],
    ['data inválida', { from: '10/03/2026' }],
    ['período invertido', { from: '2026-03-11', to: '2026-03-10' }],
    ['página zero', { page: '0' }],
    ['página grande demais', { pageSize: '101' }],
  ])('[FND-08.1] %s → 400 VALIDATION_ERROR', async (_name, query) => {
    const res = await listLogs(token, query);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('[FND-05.7] MEMBER → 403 FORBIDDEN', async () => {
    const member = await createUser({ agencyId });
    const res = await listLogs(accessFor(member));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('[FND-10.2] outra agência não enxerga nada, nem filtrando pelos ids desta', async () => {
    const other = await createUser({ agencyId: await newAgency(), agencyRole: 'OWNER' });
    const queries: Record<string, string>[] = [{}, { userId: ana.id }, { locationId }];
    for (const query of queries) {
      const res = await listLogs(accessFor(other), query);
      expect(res.body).toMatchObject({ items: [], total: 0 });
    }
  });

  it('[FND-10.2] o nome só é resolvido para usuário da própria agência', async () => {
    const mine = await newAgency();
    const admin = await createUser({ agencyId: mine, agencyRole: 'ADMIN' });
    await db.auditLog.create({
      data: { agencyId: mine, userId: ana.id, action: 'auth.login', entity: 'user' },
    });

    const res = await listLogs(accessFor(admin));

    expect(res.body.items[0]).toMatchObject({ userId: ana.id, userName: null });
  });
});
