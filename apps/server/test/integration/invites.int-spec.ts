import { createHash, randomUUID } from 'node:crypto';
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { RATE_LIMITS } from '@crmsociais/shared';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createWorker } from '../../src/app/bootstrap';
import { hashPassword } from '../../src/common/security/password-hasher';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { superClient } from '../db';
import { createTestApi, TEST_APP_URL, TEST_JWT_SECRET } from '../test-api';

const PASSWORD = 'uma-senha-longa-de-teste';
const HOUR = 3_600_000;

let app: INestApplication;
let worker: INestApplicationContext;
let redis: Redis;
let db: PrismaClient;
let passwordHash: string;

type Role = 'OWNER' | 'ADMIN' | 'MEMBER';
type Actor = { id: string; agencyId: string; agencyRole: Role };
type Person = Actor & { email: string };

async function newAgency() {
  const id = randomUUID();
  await db.agency.create({ data: { id, name: `Agência ${id}` } });
  return id;
}

function createUser(agencyId: string, agencyRole: Role = 'OWNER', accepted = true, active = true) {
  return db.user.create({
    data: {
      agencyId,
      agencyRole,
      active,
      name: `Pessoa ${randomUUID().slice(0, 8)}`,
      email: `${randomUUID()}@teste.local`,
      passwordHash: accepted ? passwordHash : null,
    },
  });
}

const accessFor = (user: Actor) =>
  new JwtService().sign(
    { sub: user.id, agencyId: user.agencyId, agencyRole: user.agencyRole, scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );

let ipCounter = 0;
const nextIp = () => `10.12.0.${(ipCounter += 1) % 255}`;
const http = () => request(app.getHttpServer());

function api(actor: Actor) {
  const authorize = (req: request.Test) => req.set('Authorization', `Bearer ${accessFor(actor)}`);
  return {
    invite: (body: object) => authorize(http().post('/api/v1/users/invite')).send(body),
    resend: (id: string) => authorize(http().post(`/api/v1/users/${id}/resend-invite`)),
  };
}

const inspect = (token: string, ip = nextIp()) =>
  http().post('/api/v1/invites/inspect').set('X-Forwarded-For', ip).send({ token });
const accept = (token: string, password = PASSWORD, ip = nextIp()) =>
  http().post('/api/v1/invites/accept').set('X-Forwarded-For', ip).send({ token, password });
const login = (email: string, password = PASSWORD) =>
  http().post('/api/v1/auth/login').set('X-Forwarded-For', nextIp()).send({ email, password });

interface Mail {
  Subject: string;
  Text: string;
  HTML: string;
  To: { Address: string }[];
}

async function mailsTo(email: string): Promise<Mail[]> {
  const base = inject('mailpitUrl');
  const search = (await (
    await fetch(`${base}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)
  ).json()) as { messages: { ID: string; Created: string }[] };
  const oldestFirst = [...search.messages].sort((a, b) => a.Created.localeCompare(b.Created));
  return Promise.all(
    oldestFirst.map(async ({ ID }) => (await (await fetch(`${base}/api/v1/message/${ID}`)).json()) as Mail),
  );
}

async function waitForMails(email: string, count = 1): Promise<Mail[]> {
  await expect.poll(async () => (await mailsTo(email)).length, { timeout: 15_000 }).toBe(count);
  return mailsTo(email);
}

function tokenIn(mail: Mail): string {
  const match = /\/convite#token=([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/.exec(mail.Text);
  expect(match, 'link do convite no e-mail').not.toBeNull();
  return match![1]!;
}

const newEmail = () => `convidado-${randomUUID()}@teste.local`;

/** Convida e devolve o usuário criado e o token que chegou por e-mail. */
async function invited(actor: Actor, agencyRole: Role = 'MEMBER') {
  const email = newEmail();
  const res = await api(actor).invite({ name: 'Pessoa Convidada', email, agencyRole });
  expect(res.status).toBe(201);
  const [mail] = await waitForMails(email);
  return { id: res.body.id as string, email, token: tokenIn(mail!) };
}

const invitesOf = (userId: string) =>
  db.userInvite.findMany({ where: { userId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const logsAbout = (entityId: string, action: string) => db.auditLog.findMany({ where: { entityId, action } });

let agencyId: string;
let owner: Person;
let admin: Person;

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  await redis.flushdb();
  app = await createTestApi();
  worker = await createWorker();
  await whenRedisReady(app.get(REDIS));
  passwordHash = await hashPassword(PASSWORD);
  agencyId = await newAgency();
  owner = await createUser(agencyId, 'OWNER');
  admin = await createUser(agencyId, 'ADMIN');
});

beforeEach(async () => {
  // Só os contadores do rate limit: as chaves da fila ficam.
  const keys = await redis.keys('rl:*');
  if (keys.length) await redis.del(...keys);
});

afterAll(async () => {
  await worker.close();
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[FND-05.1] convite', () => {
  it('[FND-05.1] cria o usuário pendente e o e-mail chega com o link de uso único', async () => {
    const email = newEmail();
    const before = Date.now();
    const res = await api(admin).invite({
      name: 'Maria <b>Silva</b>',
      email: email.toUpperCase(),
      agencyRole: 'MEMBER',
    });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ email, agencyRole: 'MEMBER', status: 'PENDING', totpEnabled: false });
    const user = await db.user.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(user).toMatchObject({ agencyId, passwordHash: null, active: true });

    const [mail] = await waitForMails(email);
    expect(mail!.To.map((to) => to.Address)).toEqual([email]);
    const token = tokenIn(mail!);
    expect(mail!.Text).toContain(`${TEST_APP_URL}/convite#token=${token}`);
    expect(mail!.HTML).toContain(`${TEST_APP_URL}/convite#token=${token}`);
    // O nome é texto digitado: no HTML entra escapado.
    expect(mail!.HTML).toContain('Maria &lt;b&gt;Silva&lt;/b&gt;');
    expect(mail!.HTML).not.toContain('<b>Silva</b>');

    // No banco só o SHA-256, com 72 h de validade.
    const [invite] = await invitesOf(user.id);
    expect(invite!.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(invite).toMatchObject({ usedAt: null, createdBy: admin.id });
    expect(invite!.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 72 * HOUR - 1000);
    expect(invite!.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 72 * HOUR + 1000);
  });

  it('[FND-05.1] a resposta não traz o token e o job concluído sai do Redis', async () => {
    const email = newEmail();
    const res = await api(owner).invite({ name: 'Sem Token', email, agencyRole: 'MEMBER' });
    const [mail] = await waitForMails(email);
    const token = tokenIn(mail!);

    expect(JSON.stringify(res.body)).not.toContain(token);
    await expect
      .poll(async () => (await redis.keys('bull:mail:invite-*')).length, { timeout: 10_000 })
      .toBe(0);
  });

  it('[FND-05.1] e-mail já cadastrado, em qualquer agência e caixa → 409 EMAIL_IN_USE', async () => {
    const other = await createUser(await newAgency(), 'MEMBER');
    for (const email of [admin.email, other.email.toUpperCase()]) {
      const res = await api(owner).invite({ name: 'Repetido', email, agencyRole: 'MEMBER' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('EMAIL_IN_USE');
    }
  });

  it('[FND-05.1] duas requisições simultâneas com o mesmo e-mail criam um usuário só', async () => {
    const email = newEmail();
    const body = { name: 'Corrida', email, agencyRole: 'MEMBER' };
    const results = await Promise.all([api(owner).invite(body), api(admin).invite(body)]);

    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe('EMAIL_IN_USE');
    expect(await db.user.count({ where: { email } })).toBe(1);
  });

  it('[FND-05.9] ADMIN não convida um OWNER; o OWNER convida', async () => {
    const email = newEmail();
    const body = { name: 'Novo Dono', email, agencyRole: 'OWNER' };

    const refused = await api(admin).invite(body);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('FORBIDDEN');
    expect(await db.user.count({ where: { email } })).toBe(0);

    expect((await api(owner).invite(body)).status).toBe(201);
  });

  it('[FND-05.9] vale o papel que está no banco, não o do access token', async () => {
    const demoted = await createUser(agencyId, 'ADMIN');
    const res = await api({ ...demoted, agencyRole: 'OWNER' }).invite({
      name: 'Novo Dono',
      email: newEmail(),
      agencyRole: 'OWNER',
    });
    expect(res.status).toBe(403);
  });

  it('[FND-05.7] MEMBER não convida nem reenvia', async () => {
    const member = await createUser(agencyId, 'MEMBER');
    const pending = await createUser(agencyId, 'MEMBER', false);
    const invite = await api(member).invite({ name: 'Alguém', email: newEmail(), agencyRole: 'MEMBER' });
    expect(invite.status).toBe(403);
    expect((await api(member).resend(pending.id)).status).toBe(403);
  });

  it('[FND-08.1] corpo com campo a mais ou e-mail inválido → 400', async () => {
    for (const body of [
      { name: 'Alguém', email: newEmail(), agencyRole: 'MEMBER', agencyId: randomUUID() },
      { name: 'Alguém', email: 'nao-e-email', agencyRole: 'MEMBER' },
    ]) {
      const res = await api(owner).invite(body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });
});

describe('[FND-05.2] aceite', () => {
  it('[FND-05.2] o link válido mostra nome e e-mail', async () => {
    const { email, token } = await invited(owner);
    const res = await inspect(token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ name: 'Pessoa Convidada', email });
  });

  it('[FND-05.2] definir a senha ativa a conta, sem login automático, e invalida o link', async () => {
    const { id, email, token } = await invited(owner);
    expect((await login(email)).status).toBe(401);

    const res = await accept(token);

    expect(res.status).toBe(204);
    expect(res.headers['set-cookie']).toBeUndefined();
    const session = await login(email);
    expect(session.status).toBe(200);
    expect(session.body.user.id).toBe(id);
    expect((await invitesOf(id))[0]!.usedAt).not.toBeNull();
    for (const again of [await accept(token), await inspect(token)]) {
      expect(again.status).toBe(400);
      expect(again.body.error.code).toBe('INVITE_INVALID');
    }
  });

  it('[FND-05.2] dois aceites simultâneos: só um vale', async () => {
    const { token } = await invited(owner);
    const results = await Promise.all([accept(token), accept(token, 'outra-senha-bem-comprida')]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 400]);
  });

  it('[FND-05.10] senha fora da política → PASSWORD_POLICY com os motivos, e o link continua valendo', async () => {
    const { token, email } = await invited(owner);
    const local = email.split('@')[0]!;

    const short = await accept(token, 'curta');
    expect(short.status).toBe(400);
    expect(short.body.error).toMatchObject({
      code: 'PASSWORD_POLICY',
      details: { reasons: ['TOO_SHORT'] },
    });
    const withEmail = await accept(token, `senha-${local}`);
    expect(withEmail.body.error.details.reasons).toEqual(['CONTAINS_EMAIL']);

    expect((await accept(token)).status).toBe(204);
  });
});

describe('[FND-05.3] link inválido', () => {
  it('[FND-05.3] expirado, usado, inexistente e de conta desativada têm a mesma resposta', async () => {
    const expired = await invited(owner);
    await db.userInvite.updateMany({
      where: { userId: expired.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const used = await invited(owner);
    expect((await accept(used.token)).status).toBe(204);
    const deactivated = await invited(owner);
    await db.user.update({ where: { id: deactivated.id }, data: { active: false } });
    const unknown = 'A'.repeat(43);

    const bodies: unknown[] = [];
    for (const token of [expired.token, used.token, deactivated.token, unknown]) {
      // Mesmo com a senha ruim: a resposta não pode revelar se o convite existe.
      for (const res of [await inspect(token), await accept(token), await accept(token, 'curta')]) {
        expect(res.status).toBe(400);
        bodies.push(res.body);
      }
    }
    expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(1);
    expect(bodies[0]).toMatchObject({ error: { code: 'INVITE_INVALID' } });
    expect((await db.user.findUniqueOrThrow({ where: { id: expired.id } })).passwordHash).toBeNull();
  });

  it('[FND-07.1] o limite invite vale para inspect e accept', async () => {
    const token = 'B'.repeat(43);
    const ip = '10.12.9.9';
    for (let i = 0; i < RATE_LIMITS.invite.limit; i++) {
      expect((await inspect(token, ip)).status).toBe(400);
    }
    for (const res of [await inspect(token, ip), await accept(token, PASSWORD, ip)]) {
      expect(res.status).toBe(429);
      expect(res.body.error.code).toBe('RATE_LIMITED');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    }
  });
});

describe('[FND-05.4] reenvio', () => {
  it('[FND-05.4] o link novo vale e o anterior deixa de valer', async () => {
    const first = await invited(owner);

    const res = await api(admin).resend(first.id);

    expect(res.status).toBe(204);
    const mails = await waitForMails(first.email, 2);
    const second = tokenIn(mails[1]!);
    expect(second).not.toBe(first.token);
    expect((await inspect(first.token)).body.error.code).toBe('INVITE_INVALID');
    expect((await inspect(second)).status).toBe(200);
    expect((await invitesOf(first.id)).filter((invite) => !invite.usedAt)).toHaveLength(1);
  });

  it('[FND-05.4] quem já tem senha ou está desativado → 409 INVITE_NOT_PENDING', async () => {
    const accepted = await createUser(agencyId, 'MEMBER');
    const deactivated = await createUser(agencyId, 'MEMBER', false, false);
    for (const target of [accepted, deactivated]) {
      const res = await api(owner).resend(target.id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('INVITE_NOT_PENDING');
      expect(await invitesOf(target.id)).toHaveLength(0);
    }
  });

  it('[FND-05.4] usuário de outra agência ou inexistente → 404', async () => {
    const foreign = await createUser(await newAgency(), 'MEMBER', false);
    for (const id of [foreign.id, randomUUID()]) {
      const res = await api(owner).resend(id);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    }
  });

  it('[FND-05.9] ADMIN não reenvia o convite de um OWNER pendente', async () => {
    const pendingOwner = await createUser(agencyId, 'OWNER', false);
    expect((await api(admin).resend(pendingOwner.id)).status).toBe(403);
    expect((await api(owner).resend(pendingOwner.id)).status).toBe(204);
  });
});

describe('[FND-10.1] auditoria dos convites', () => {
  it('[FND-10.1] convite, reenvio e aceite entram sem token nem e-mail em claro', async () => {
    const first = await invited(owner);
    await api(admin).resend(first.id);
    const second = tokenIn((await waitForMails(first.email, 2))[1]!);
    expect((await accept(second)).status).toBe(204);

    const [created] = await logsAbout(first.id, 'user.invited');
    const [resent] = await logsAbout(first.id, 'user.invite_resent');
    const [acceptedLog] = await logsAbout(first.id, 'user.invite_accepted');
    expect(created).toMatchObject({ agencyId, userId: owner.id, entity: 'user' });
    expect(resent).toMatchObject({ agencyId, userId: admin.id });
    expect(acceptedLog).toMatchObject({ agencyId, userId: first.id });
    expect(acceptedLog!.ipHash).toMatch(/^[0-9a-f]{64}$/);
    const dump = JSON.stringify([created, resent, acceptedLog]);
    for (const secret of [first.token, second, first.email, PASSWORD]) expect(dump).not.toContain(secret);
  });
});
