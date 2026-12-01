import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { hashPassword } from '../../src/common/security/password-hasher';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import type { AgencyRole, PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { base32Decode, currentStep, hotp, newTotpSecret } from '../../src/modules/auth/totp';
import { superClient } from '../db';
import { createTestApi, TEST_JWT_SECRET, TEST_TOKEN_ENCRYPTION_KEY } from '../test-api';

const BASE = '/api/v1/auth';
const PASSWORD = 'uma-senha-longa-de-teste';
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let passwordHash: string;
const agencyId = randomUUID();

interface UserOptions {
  agencyRole?: AgencyRole;
  /** `true` = já com as 2 etapas ativas. */
  totp?: boolean;
}

async function createUser({ agencyRole = 'MEMBER', totp = false }: UserOptions = {}) {
  const secret = newTotpSecret();
  const user = await db.user.create({
    data: {
      agencyId,
      name: 'Pessoa de Teste',
      email: `${randomUUID()}@teste.local`,
      agencyRole,
      passwordHash,
      ...(totp && { totpSecret: cipher.encrypt(secret), totpEnabledAt: new Date() }),
    },
  });
  return { ...user, secret };
}

/** Código do passo atual deslocado de `offset` (a janela aceita -1, 0 e +1). */
const codeFor = (secret: string, offset = 0) => hotp(base32Decode(secret), currentStep() + offset);

/** Um código que não vale em nenhum passo próximo. */
function wrongCode(secret: string): string {
  const near = [-2, -1, 0, 1, 2].map((offset) => codeFor(secret, offset));
  return ['000000', '111111', '222222', '333333', '444444', '555555'].find((c) => !near.includes(c))!;
}

/** Um IP por chamada: o limite `auth` não interfere no que não é teste dele. */
let ipCounter = 0;
const nextIp = () => {
  ipCounter += 1;
  return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
};

function post(path: string, { ip = nextIp(), token }: { ip?: string; token?: string } = {}) {
  const req = request(app.getHttpServer()).post(`${BASE}/${path}`).set('X-Forwarded-For', ip);
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
}

const login = (email: string, password = PASSWORD) => post('login').send({ email, password });
const loginTotp = (challengeToken: string, code: string) => post('login/totp').send({ challengeToken, code });
const setup = (token: string) => post('totp/setup', { token });
const confirm = (token: string, code: string) => post('totp/confirm', { token }).send({ code });
const disable = (token: string, code: string) => post('totp/disable', { token }).send({ code });
const me = (token: string) =>
  request(app.getHttpServer()).get(`${BASE}/me`).set('Authorization', `Bearer ${token}`);
const refresh = (cookie: string) => post('refresh').set('Cookie', cookie);

function setCookieHeader(res: request.Response): string {
  const header = res.headers['set-cookie'] as unknown as string[] | undefined;
  return header?.find((value) => value.startsWith('refresh_token=')) ?? '';
}
const cookieOf = (res: request.Response) => setCookieHeader(res).split(';')[0]!;

async function challengeFor(email: string): Promise<string> {
  const res = await login(email);
  expect(res.status).toBe(200);
  expect(res.body.step).toBe('TOTP');
  return res.body.challengeToken as string;
}

/** Sessão completa de quem não tem as 2 etapas (só MEMBER chega aqui). */
async function memberSession() {
  const user = await createUser();
  const res = await login(user.email);
  return { user, token: res.body.accessToken as string, cookie: cookieOf(res) };
}

/** Sessão completa de quem já tem as 2 etapas, passando pelas duas telas. */
async function totpSession(options: UserOptions = {}) {
  const user = await createUser({ ...options, totp: true });
  const res = await loginTotp(await challengeFor(user.email), codeFor(user.secret, -1));
  expect(res.status).toBe(200);
  return { user, token: res.body.accessToken as string, cookie: cookieOf(res) };
}

/** OWNER ou ADMIN sem 2 etapas: só o token de configuração. */
async function setupSession(agencyRole: AgencyRole = 'OWNER') {
  const user = await createUser({ agencyRole });
  const res = await login(user.email);
  expect(res.body.step).toBe('TOTP_SETUP');
  return { user, token: res.body.accessToken as string };
}

const row = (id: string) => db.user.findUniqueOrThrow({ where: { id } });
const tokens = (userId: string) => db.refreshToken.count({ where: { userId } });
const activeTokens = (userId: string) => db.refreshToken.count({ where: { userId, revokedAt: null } });

function expectError(res: request.Response, status: number, code: string) {
  expect({ status: res.status, code: res.body.error?.code }).toEqual({ status, code });
}

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
  passwordHash = await hashPassword(PASSWORD);
  await db.agency.create({ data: { id: agencyId, name: 'Agência do TOTP' } });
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

describe('[FND-03.1] ativar a verificação em 2 etapas', () => {
  it('[FND-03.1][FND-03.5] setup devolve QR code e segredo; o banco guarda o segredo cifrado e ainda inativo', async () => {
    const { user, token } = await memberSession();

    const res = await setup(token);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      secret: expect.stringMatching(/^[A-Z2-7]{32}$/),
      otpauthUrl: expect.stringContaining(`secret=${res.body.secret}`),
      qrDataUrl: expect.stringMatching(/^data:image\/png;base64,/),
    });
    const saved = await row(user.id);
    expect(saved.totpSecret).toMatch(/^v1\./);
    expect(saved.totpSecret).not.toContain(res.body.secret);
    expect(cipher.decrypt(saved.totpSecret!)).toBe(res.body.secret);
    expect(saved.totpEnabledAt).toBeNull();
    // Pendente não muda o login.
    expect((await login(user.email)).body.accessToken).toEqual(expect.any(String));
  });

  it('[FND-03.1] confirm ativa, entrega sessão completa e troca o refresh atual', async () => {
    const { user, token, cookie } = await memberSession();
    const { secret } = (await setup(token)).body;

    const res = await post('totp/confirm', { token })
      .set('Cookie', cookie)
      .send({ code: codeFor(secret) });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      accessToken: expect.any(String),
      user: { id: user.id, name: user.name, email: user.email, agencyRole: 'MEMBER' },
    });
    expect((await me(res.body.accessToken)).body.totpEnabled).toBe(true);
    expect((await row(user.id)).totpEnabledAt).not.toBeNull();
    expect(cookieOf(res)).not.toBe(cookie);
    expect(await activeTokens(user.id)).toBe(1);
    expect((await refresh(cookieOf(res))).status).toBe(200);
  });

  it('[FND-03.1] confirm com código errado não ativa', async () => {
    const { user, token } = await memberSession();
    const { secret } = (await setup(token)).body;

    expectError(await confirm(token, wrongCode(secret)), 401, 'TOTP_INVALID');
    expect((await row(user.id)).totpEnabledAt).toBeNull();
  });

  it('[FND-03.1] refazer o setup troca o segredo pendente', async () => {
    const { user, token } = await memberSession();
    const first = (await setup(token)).body.secret as string;
    const second = (await setup(token)).body.secret as string;

    expect(second).not.toBe(first);
    expect(cipher.decrypt((await row(user.id)).totpSecret!)).toBe(second);
    expect((await confirm(token, codeFor(second))).status).toBe(200);
  });

  it('[FND-03.1] confirm sem setup → 409 TOTP_SETUP_MISSING', async () => {
    const { token } = await memberSession();
    expectError(await confirm(token, '123456'), 409, 'TOTP_SETUP_MISSING');
  });

  it('[FND-03.1] com as 2 etapas ativas, setup e confirm → 409 TOTP_ALREADY_ENABLED e nada muda', async () => {
    const { user, token } = await totpSession();
    const before = await row(user.id);

    expectError(await setup(token), 409, 'TOTP_ALREADY_ENABLED');
    expectError(await confirm(token, codeFor(user.secret, 1)), 409, 'TOTP_ALREADY_ENABLED');

    const after = await row(user.id);
    expect(after.totpSecret).toBe(before.totpSecret);
    expect(after.totpEnabledAt).toEqual(before.totpEnabledAt);
  });

  it.each(['12345', '1234567', 'abcdef'])('[FND-08.1] código "%s" → 400 VALIDATION_ERROR', async (code) => {
    const { token } = await memberSession();
    expectError(await confirm(token, code), 400, 'VALIDATION_ERROR');
  });
});

describe('[FND-03.1] desativar', () => {
  it('[FND-03.1] com um código válido apaga o segredo, e o login volta a ter uma etapa', async () => {
    const { user, token } = await totpSession();

    const res = await disable(token, codeFor(user.secret));

    expect(res.status).toBe(204);
    expect(await row(user.id)).toMatchObject({ totpSecret: null, totpEnabledAt: null, totpLastStep: null });
    expect((await login(user.email)).body.accessToken).toEqual(expect.any(String));
  });

  it('[FND-03.1] com código errado continua ativa', async () => {
    const { user, token } = await totpSession();
    expectError(await disable(token, wrongCode(user.secret)), 401, 'TOTP_INVALID');
    expect((await row(user.id)).totpEnabledAt).not.toBeNull();
  });

  it('[FND-03.1] sem as 2 etapas ativas → 409 TOTP_NOT_ENABLED', async () => {
    const { token } = await memberSession();
    expectError(await disable(token, '123456'), 409, 'TOTP_NOT_ENABLED');
  });

  it.each(['OWNER', 'ADMIN'] as const)(
    '[FND-03.3] %s não desativa: 409 TOTP_REQUIRED_FOR_ROLE',
    async (agencyRole) => {
      const { user, token } = await totpSession({ agencyRole });
      expectError(await disable(token, codeFor(user.secret)), 409, 'TOTP_REQUIRED_FOR_ROLE');
      expect((await row(user.id)).totpEnabledAt).not.toBeNull();
    },
  );
});

describe('[FND-03.2] login em duas etapas', () => {
  it('[FND-03.2] a senha certa só abre a etapa do código: sem access, sem cookie, sem refresh', async () => {
    const user = await createUser({ totp: true });

    const res = await login(user.email);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ step: 'TOTP', challengeToken: expect.any(String) });
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(await tokens(user.id)).toBe(0);
    expect((await row(user.id)).lastLoginAt).toBeNull();
  });

  it('[FND-03.2] senha errada não revela que a conta tem 2 etapas', async () => {
    const user = await createUser({ totp: true });
    expectError(await login(user.email, 'senha-errada'), 401, 'INVALID_CREDENTIALS');
  });

  it('[FND-03.2] com o código certo entrega a sessão completa', async () => {
    const user = await createUser({ totp: true });

    const res = await loginTotp(await challengeFor(user.email), codeFor(user.secret));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      accessToken: expect.any(String),
      user: { id: user.id, name: user.name, email: user.email, agencyRole: 'MEMBER' },
    });
    expect(new JwtService().decode(res.body.accessToken)).toMatchObject({ scope: 'full' });
    expect(setCookieHeader(res)).toMatch(/HttpOnly.*Secure.*SameSite=Strict/);
    expect(await activeTokens(user.id)).toBe(1);
    expect((await row(user.id)).lastLoginAt).not.toBeNull();
  });

  it('[FND-03.2] código errado → TOTP_INVALID, e o mesmo challenge ainda aceita o certo', async () => {
    const user = await createUser({ totp: true });
    const challenge = await challengeFor(user.email);

    const wrong = await loginTotp(challenge, wrongCode(user.secret));
    expectError(wrong, 401, 'TOTP_INVALID');
    expect(wrong.headers['set-cookie']).toBeUndefined();
    expect((await loginTotp(challenge, codeFor(user.secret))).status).toBe(200);
  });

  it('[FND-03.2] o challengeToken vale 5 min e uma vez só', async () => {
    const user = await createUser({ totp: true });
    const challenge = await challengeFor(user.email);
    const payload = new JwtService().verify(challenge, { secret: TEST_JWT_SECRET });
    expect(payload).toMatchObject({ sub: user.id, purpose: 'totp', jti: expect.any(String) });
    expect(payload.exp - payload.iat).toBe(5 * 60);
    const ttl = await redis.ttl(`totp:challenge:${payload.jti}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(300);

    expect((await loginTotp(challenge, codeFor(user.secret))).status).toBe(200);
    // Código novo e válido: o que é recusado é o challenge.
    expectError(await loginTotp(challenge, codeFor(user.secret, 1)), 401, 'UNAUTHORIZED');
    expect(await activeTokens(user.id)).toBe(1);
  });

  it('[FND-03.2] o mesmo challenge em paralelo, com códigos diferentes, abre uma sessão só', async () => {
    const user = await createUser({ totp: true });
    const challenge = await challengeFor(user.email);

    const results = await Promise.all([
      loginTotp(challenge, codeFor(user.secret, 0)),
      loginTotp(challenge, codeFor(user.secret, 1)),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(await activeTokens(user.id)).toBe(1);
  });

  const sign = (payload: object, secret = TEST_JWT_SECRET, expiresIn = 300) =>
    new JwtService().sign(payload, { secret, expiresIn });
  const claims = (sub: string) => ({ sub, purpose: 'totp', jti: randomUUID() });

  it.each<[string, (sub: string) => string]>([
    ['assinado com outro segredo', (sub) => sign(claims(sub), 'x'.repeat(40))],
    ['vencido', (sub) => sign(claims(sub), TEST_JWT_SECRET, -10)],
    ['bem assinado, mas nunca emitido', (sub) => sign(claims(sub))],
    ['de outro tipo (access token)', (sub) => sign({ sub, agencyId, agencyRole: 'MEMBER', scope: 'full' })],
    ['que é um texto qualquer', () => 'um-texto-qualquer-bem-comprido'],
  ])('[FND-03.2] challenge %s → 401', async (_name, forge) => {
    const user = await createUser({ totp: true });
    expectError(await loginTotp(forge(user.id), codeFor(user.secret)), 401, 'UNAUTHORIZED');
    expect(await tokens(user.id)).toBe(0);
  });

  it('[FND-03.2] o challenge não serve de access token', async () => {
    const user = await createUser({ totp: true });
    expectError(await me(await challengeFor(user.email)), 401, 'UNAUTHORIZED');
  });

  it.each([
    ['desativado', { active: false }],
    ['com as 2 etapas redefinidas', { totpSecret: null, totpEnabledAt: null }],
  ])('[FND-03.2] usuário %s entre as duas etapas → 401', async (_name, data) => {
    const user = await createUser({ totp: true });
    const challenge = await challengeFor(user.email);
    await db.user.update({ where: { id: user.id }, data });

    expectError(await loginTotp(challenge, codeFor(user.secret)), 401, 'UNAUTHORIZED');
    expect(await tokens(user.id)).toBe(0);
  });

  it('[FND-08.1] corpo sem challengeToken ou com campo a mais → 400', async () => {
    expectError(await post('login/totp').send({ code: '123456' }), 400, 'VALIDATION_ERROR');
    const extra = { challengeToken: 'x'.repeat(40), code: '123456', email: 'a@teste.local' };
    expectError(await post('login/totp').send(extra), 400, 'VALIDATION_ERROR');
  });

  it('[FND-07.1] a 6ª chamada de login/totp do mesmo IP no minuto → 429', async () => {
    const ip = nextIp();
    const body = { challengeToken: 'x'.repeat(40), code: '123456' };
    for (let i = 0; i < 5; i++) expect((await post('login/totp', { ip }).send(body)).status).toBe(401);

    expectError(await post('login/totp', { ip }).send(body), 429, 'RATE_LIMITED');
  });
});

describe('[FND-03.3] OWNER e ADMIN sem as 2 etapas', () => {
  it.each(['OWNER', 'ADMIN'] as const)(
    '[FND-03.3] %s recebe só o escopo de configuração, sem refresh',
    async (agencyRole) => {
      const user = await createUser({ agencyRole });

      const res = await login(user.email);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ step: 'TOTP_SETUP', accessToken: expect.any(String) });
      expect(new JwtService().decode(res.body.accessToken)).toMatchObject({ scope: 'totp_setup' });
      expect(res.headers['set-cookie']).toBeUndefined();
      expect(await tokens(user.id)).toBe(0);

      const profile = await me(res.body.accessToken);
      expect(profile.body).toMatchObject({ totpEnabled: false, totpRequired: true });
    },
  );

  it('[FND-03.3] fora das rotas de configuração → 403 TOTP_SETUP_REQUIRED', async () => {
    const { token } = await setupSession();
    expectError(await disable(token, '123456'), 403, 'TOTP_SETUP_REQUIRED');
  });

  it('[FND-03.3] o escopo de configuração permite sair', async () => {
    const { token } = await setupSession();
    expect((await post('logout', { token })).status).toBe(204);
  });

  it('[FND-03.3] confirm entrega a sessão completa; o próximo login já pede o código', async () => {
    const { user, token } = await setupSession();
    const { secret } = (await setup(token)).body;

    const res = await confirm(token, codeFor(secret));

    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(user.id);
    expect(new JwtService().decode(res.body.accessToken)).toMatchObject({ scope: 'full' });
    expect((await refresh(cookieOf(res))).status).toBe(200);
    expect((await row(user.id)).lastLoginAt).not.toBeNull();
    expect((await login(user.email)).body.step).toBe('TOTP');
  });

  it('[FND-03.3] o token de configuração não serve para trocar o segredo já ativado', async () => {
    const { token } = await setupSession();
    const { secret } = (await setup(token)).body;
    await confirm(token, codeFor(secret));

    expectError(await setup(token), 409, 'TOTP_ALREADY_ENABLED');
  });

  it.each(['OWNER', 'ADMIN'] as const)(
    '[FND-03.3] refresh de %s que ficou sem as 2 etapas não renova',
    async (agencyRole) => {
      const { user, cookie } = await totpSession({ agencyRole });
      await db.user.update({ where: { id: user.id }, data: { totpSecret: null, totpEnabledAt: null } });

      expectError(await refresh(cookie), 401, 'UNAUTHORIZED');
    },
  );
});

describe('[FND-03.4] o mesmo código não vale duas vezes', () => {
  it('[FND-03.4] código usado num login → TOTP_INVALID no seguinte', async () => {
    const user = await createUser({ totp: true });
    const code = codeFor(user.secret);
    expect((await loginTotp(await challengeFor(user.email), code)).status).toBe(200);

    expectError(await loginTotp(await challengeFor(user.email), code), 401, 'TOTP_INVALID');
  });

  it('[FND-03.4] código usado na ativação → TOTP_INVALID no login e na desativação', async () => {
    const { user, token } = await memberSession();
    const { secret } = (await setup(token)).body;
    const code = codeFor(secret);
    expect((await confirm(token, code)).status).toBe(200);

    expectError(await loginTotp(await challengeFor(user.email), code), 401, 'TOTP_INVALID');
    expectError(await disable(token, code), 401, 'TOTP_INVALID');
  });

  it('[FND-03.4] dois logins simultâneos com o mesmo código: só um passa', async () => {
    const user = await createUser({ totp: true });
    const challenges = [await challengeFor(user.email), await challengeFor(user.email)];
    const code = codeFor(user.secret);

    const results = await Promise.all(challenges.map((challenge) => loginTotp(challenge, code)));

    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(await activeTokens(user.id)).toBe(1);
  });
});

describe('[FND-03.7] código errado conta para o bloqueio', () => {
  async function failCodes(challenge: string, secret: string, times: number) {
    for (let i = 0; i < times; i++) {
      expectError(await loginTotp(challenge, wrongCode(secret)), 401, 'TOTP_INVALID');
    }
  }

  it('[FND-03.7] 10 códigos errados bloqueiam o código certo e a senha', async () => {
    const user = await createUser({ totp: true });
    const challenge = await challengeFor(user.email);
    await failCodes(challenge, user.secret, 10);

    const res = await loginTotp(challenge, codeFor(user.secret));
    expectError(res, 429, 'ACCOUNT_LOCKED');
    expect(res.body.error.details).toEqual({ retryAfterMinutes: 15 });
    expectError(await login(user.email), 429, 'ACCOUNT_LOCKED');
    expect(await tokens(user.id)).toBe(0);
  });

  it('[FND-03.7] acertar a senha não zera o contador', async () => {
    const user = await createUser({ totp: true });
    await failCodes(await challengeFor(user.email), user.secret, 5);
    await failCodes(await challengeFor(user.email), user.secret, 5);

    expectError(await login(user.email), 429, 'ACCOUNT_LOCKED');
  });

  it('[FND-03.7] falhas de senha e de código somam no mesmo contador', async () => {
    const user = await createUser({ totp: true });
    for (let i = 0; i < 5; i++) await login(user.email, 'senha-errada');
    await failCodes(await challengeFor(user.email), user.secret, 5);

    expectError(await login(user.email), 429, 'ACCOUNT_LOCKED');
  });

  it('[FND-03.7] o login completo zera o contador', async () => {
    const user = await createUser({ totp: true });
    const challenge = await challengeFor(user.email);
    await failCodes(challenge, user.secret, 9);
    expect((await loginTotp(challenge, codeFor(user.secret))).status).toBe(200);

    await failCodes(await challengeFor(user.email), user.secret, 9);
    expect((await login(user.email)).status).toBe(200);
  });

  it('[FND-03.7] rajada em paralelo não passa de 10 códigos avaliados', async () => {
    const user = await createUser({ totp: true });
    const challenge = await challengeFor(user.email);

    const results = await Promise.all(
      Array.from({ length: 20 }, () => loginTotp(challenge, wrongCode(user.secret))),
    );

    const codes = results.map((r) => r.body.error.code as string);
    expect(codes.filter((c) => c === 'TOTP_INVALID')).toHaveLength(10);
    expect(codes.filter((c) => c === 'ACCOUNT_LOCKED')).toHaveLength(10);
  });

  it('[FND-03.7] na ativação, 10 códigos errados bloqueiam', async () => {
    const { token } = await memberSession();
    const { secret } = (await setup(token)).body;
    for (let i = 0; i < 10; i++) {
      expectError(await confirm(token, wrongCode(secret)), 401, 'TOTP_INVALID');
    }
    expectError(await confirm(token, codeFor(secret)), 429, 'ACCOUNT_LOCKED');
  });

  it('[FND-03.7] na desativação, 10 códigos errados bloqueiam', async () => {
    const { user, token } = await totpSession();
    for (let i = 0; i < 10; i++) {
      expectError(await disable(token, wrongCode(user.secret)), 401, 'TOTP_INVALID');
    }
    expectError(await disable(token, codeFor(user.secret)), 429, 'ACCOUNT_LOCKED');
    expect((await row(user.id)).totpEnabledAt).not.toBeNull();
  });
});
