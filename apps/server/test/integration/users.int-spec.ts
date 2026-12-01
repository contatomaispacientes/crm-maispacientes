import { createHmac, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { resetTotpByEmail, runResetTotpCli } from '../../src/cli/reset-totp';
import { hashPassword } from '../../src/common/security/password-hasher';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { newTotpSecret } from '../../src/modules/auth/totp';
import { superClient } from '../db';
import { createTestApi, TEST_JWT_SECRET, TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

const PASSWORD = 'uma-senha-longa-de-teste';
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let passwordHash: string;

interface UserOptions {
  agencyId: string;
  agencyRole?: 'OWNER' | 'ADMIN' | 'MEMBER';
  name?: string;
  email?: string;
  active?: boolean;
  accepted?: boolean;
  totp?: boolean;
  lastLoginAt?: Date;
  createdAt?: Date;
}

async function newAgency() {
  const id = randomUUID();
  await db.agency.create({ data: { id, name: `Agência ${id}` } });
  return id;
}

function createUser({
  agencyId,
  agencyRole = 'MEMBER',
  name = `Pessoa ${randomUUID().slice(0, 8)}`,
  email = `${randomUUID()}@teste.local`,
  active = true,
  accepted = true,
  totp = false,
  lastLoginAt,
  createdAt,
}: UserOptions) {
  return db.user.create({
    data: {
      agencyId,
      name,
      email,
      agencyRole,
      active,
      lastLoginAt,
      createdAt,
      passwordHash: accepted ? passwordHash : null,
      ...(totp && { totpSecret: cipher.encrypt(newTotpSecret()), totpEnabledAt: new Date() }),
    },
  });
}

type Actor = { id: string; agencyId: string; agencyRole: string };

const accessFor = (user: Actor) =>
  new JwtService().sign(
    { sub: user.id, agencyId: user.agencyId, agencyRole: user.agencyRole, scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );

function api(actor: Actor) {
  const authorize = (req: request.Test) => req.set('Authorization', `Bearer ${accessFor(actor)}`);
  const server = () => request(app.getHttpServer());
  return {
    list: (query: Record<string, string | number> = {}) =>
      authorize(server().get('/api/v1/users').query(query)),
    patch: (id: string, body: object) => authorize(server().patch(`/api/v1/users/${id}`)).send(body),
    deactivate: (id: string) => authorize(server().post(`/api/v1/users/${id}/deactivate`)),
    activate: (id: string) => authorize(server().post(`/api/v1/users/${id}/activate`)),
    resetTotp: (id: string) => authorize(server().post(`/api/v1/users/${id}/reset-totp`)),
  };
}

let ipCounter = 0;
const nextIp = () => `10.11.0.${(ipCounter += 1) % 255}`;

async function signIn(email: string): Promise<string> {
  const res = await request(app.getHttpServer())
    .post('/api/v1/auth/login')
    .set('X-Forwarded-For', nextIp())
    .send({ email, password: PASSWORD });
  expect(res.status).toBe(200);
  return (res.headers['set-cookie'] as unknown as string[])
    .find((c) => c.startsWith('refresh_token='))!
    .split(';')[0]!;
}

const refresh = (cookie: string) =>
  request(app.getHttpServer())
    .post('/api/v1/auth/refresh')
    .set('X-Forwarded-For', nextIp())
    .set('Cookie', cookie);

const reload = (id: string) => db.user.findUniqueOrThrow({ where: { id } });
const logsAbout = (entityId: string, action?: string) =>
  db.auditLog.findMany({
    where: { entityId, ...(action && { action }) },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
const activeOwners = (agencyId: string) =>
  db.user.count({ where: { agencyId, agencyRole: 'OWNER', active: true, passwordHash: { not: null } } });

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
  passwordHash = await hashPassword(PASSWORD);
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

describe('[FND-05.4] GET /users', () => {
  let admin: Actor;
  let agencyId: string;

  beforeAll(async () => {
    agencyId = await newAgency();
    const day = (n: number) => new Date(Date.UTC(2026, 0, n));
    admin = await createUser({
      agencyId,
      agencyRole: 'ADMIN',
      name: 'Carla Admin',
      email: `carla-${agencyId}@teste.local`,
      createdAt: day(1),
      lastLoginAt: day(5),
    });
    await createUser({ agencyId, name: 'Ana 100% Redes', createdAt: day(2), lastLoginAt: day(9) });
    await createUser({ agencyId, name: 'Bruno Pendente', accepted: false, createdAt: day(3) });
    await createUser({ agencyId, name: 'Davi_Inativo', active: false, createdAt: day(4), totp: true });
    await createUser({ agencyId: await newAgency(), name: 'Ana de Outra Agência' });
  });

  const namesOf = (res: request.Response) => (res.body.items as { name: string }[]).map((u) => u.name);

  it('[FND-05.4] lista só a própria agência, por nome, sem nenhum campo sensível', async () => {
    const res = await api(admin).list();

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ page: 1, pageSize: 20, total: 4 });
    expect(namesOf(res)).toEqual(['Ana 100% Redes', 'Bruno Pendente', 'Carla Admin', 'Davi_Inativo']);
    expect(Object.keys(res.body.items[0]).sort()).toEqual([
      'agencyRole',
      'createdAt',
      'email',
      'id',
      'lastLoginAt',
      'name',
      'status',
      'totpEnabled',
    ]);
    expect(res.body.items[3]).toMatchObject({ status: 'INACTIVE', totpEnabled: true, lastLoginAt: null });
    expect(JSON.stringify(res.body)).not.toMatch(/argon2|totpSecret|passwordHash/);
  });

  it.each([
    ['PENDING', ['Bruno Pendente']],
    ['INACTIVE', ['Davi_Inativo']],
    ['ACTIVE', ['Ana 100% Redes', 'Carla Admin']],
  ])('[FND-05.4] filtra pela situação %s', async (status, names) => {
    expect(namesOf(await api(admin).list({ status }))).toEqual(names);
  });

  it('[FND-05.4] filtra por papel e busca por nome ou e-mail, sem diferenciar maiúsculas', async () => {
    expect(namesOf(await api(admin).list({ agencyRole: 'ADMIN' }))).toEqual(['Carla Admin']);
    expect(namesOf(await api(admin).list({ search: 'bruno' }))).toEqual(['Bruno Pendente']);
    expect(namesOf(await api(admin).list({ search: `CARLA-${agencyId}` }))).toEqual(['Carla Admin']);
  });

  it.each([
    ['%', ['Ana 100% Redes']],
    ['_', ['Davi_Inativo']],
    ['\\', []],
  ])('[FND-08.2] a busca por "%s" é texto literal, não curinga', async (search, names) => {
    expect(namesOf(await api(admin).list({ search }))).toEqual(names);
  });

  it('[FND-08.2] ordena só pelas opções da lista, e pagina', async () => {
    expect(namesOf(await api(admin).list({ sort: 'created_desc' }))).toEqual([
      'Davi_Inativo',
      'Bruno Pendente',
      'Ana 100% Redes',
      'Carla Admin',
    ]);
    // Quem nunca entrou vai para o fim.
    expect(namesOf(await api(admin).list({ sort: 'last_login_desc' })).slice(0, 2)).toEqual([
      'Ana 100% Redes',
      'Carla Admin',
    ]);
    const second = await api(admin).list({ page: 2, pageSize: 3 });
    expect(second.body).toMatchObject({ page: 2, pageSize: 3, total: 4 });
    expect(namesOf(second)).toEqual(['Davi_Inativo']);
  });

  it.each<[string, Record<string, string>]>([
    ['ordenação fora da lista', { sort: 'password_hash' }],
    ['situação desconhecida', { status: 'DELETED' }],
    ['campo desconhecido', { agencyId: randomUUID() }],
  ])('[FND-08.1] %s → 400 VALIDATION_ERROR', async (_name, query) => {
    const res = await api(admin).list(query);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('[FND-05.7] MEMBER não lista usuários', async () => {
    const res = await api(await createUser({ agencyId })).list();
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });
});

describe('[FND-05.4] PATCH /users/:id', () => {
  let agencyId: string;
  let owner: Actor;
  let admin: Actor;

  beforeAll(async () => {
    agencyId = await newAgency();
    owner = await createUser({ agencyId, agencyRole: 'OWNER', totp: true });
    admin = await createUser({ agencyId, agencyRole: 'ADMIN', totp: true });
  });

  it('[FND-05.4][FND-10.1] muda nome e papel, com antes e depois na auditoria', async () => {
    const user = await createUser({ agencyId, name: 'Nome Antigo' });

    const res = await api(admin).patch(user.id, { name: '  Nome Novo ', agencyRole: 'ADMIN' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: user.id, name: 'Nome Novo', agencyRole: 'ADMIN', status: 'ACTIVE' });
    const [row] = await logsAbout(user.id);
    expect(row).toMatchObject({
      action: 'user.updated',
      entity: 'user',
      userId: admin.id,
      agencyId,
      data: {
        before: { name: 'Nome Antigo', agencyRole: 'MEMBER' },
        after: { name: 'Nome Novo', agencyRole: 'ADMIN' },
      },
    });
  });

  it('[FND-02.8] mudar o papel derruba o refresh, sem acusar reuso', async () => {
    const user = await createUser({ agencyId });
    const cookie = await signIn(user.email);

    expect((await api(admin).patch(user.id, { agencyRole: 'ADMIN' })).status).toBe(200);

    expect((await refresh(cookie)).status).toBe(401);
    expect(await logsAbout(user.id, 'auth.refresh_reuse')).toEqual([]);
    expect(await db.refreshToken.count({ where: { userId: user.id } })).toBe(0);
  });

  it('[FND-02.8] mudar só o nome mantém a sessão', async () => {
    const user = await createUser({ agencyId });
    const cookie = await signIn(user.email);

    await api(admin).patch(user.id, { name: 'Outro Nome', agencyRole: 'MEMBER' });

    expect((await refresh(cookie)).status).toBe(200);
  });

  it('[FND-05.4] sem mudança de verdade não grava auditoria', async () => {
    const user = await createUser({ agencyId });
    const res = await api(admin).patch(user.id, { name: user.name, agencyRole: 'MEMBER' });
    expect(res.status).toBe(200);
    expect(await logsAbout(user.id)).toEqual([]);
  });

  it('[FND-05.5] quem deixa de ser MEMBER perde os vínculos com sub-contas', async () => {
    const user = await createUser({ agencyId });
    const location = await db.location.create({ data: { agencyId, name: `Clínica ${randomUUID()}` } });
    await db.locationUser.create({
      data: { agencyId, locationId: location.id, userId: user.id, role: 'EDITOR' },
    });

    await api(owner).patch(user.id, { agencyRole: 'ADMIN' });

    expect(await db.locationUser.count({ where: { userId: user.id } })).toBe(0);
    const [row] = await logsAbout(user.id, 'user.updated');
    expect(row!.data).toMatchObject({ removedMemberships: 1 });
  });

  it.each([
    ['promover a OWNER', 'MEMBER', { agencyRole: 'OWNER' }],
    ['rebaixar um OWNER', 'OWNER', { agencyRole: 'MEMBER' }],
  ] as const)('[FND-05.9] ADMIN não pode %s', async (_name, from, body) => {
    const target = await createUser({ agencyId, agencyRole: from });

    const res = await api(admin).patch(target.id, body);

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect((await reload(target.id)).agencyRole).toBe(from);
  });

  it.each(['deactivate', 'activate'] as const)('[FND-05.9] ADMIN não pode %s um OWNER', async (action) => {
    const target = await createUser({ agencyId, agencyRole: 'OWNER', active: action === 'deactivate' });

    const res = await api(admin)[action](target.id);

    expect(res.status).toBe(403);
    expect((await reload(target.id)).active).toBe(action === 'deactivate');
  });

  it('[FND-05.9] OWNER promove outro OWNER', async () => {
    const target = await createUser({ agencyId });
    const res = await api(owner).patch(target.id, { agencyRole: 'OWNER' });
    expect(res.status).toBe(200);
    expect(res.body.agencyRole).toBe('OWNER');
  });

  it('[FND-05.9][FND-02.8] o papel de quem age vem do banco: token antigo de OWNER não vale', async () => {
    const demoted = await createUser({ agencyId, agencyRole: 'ADMIN' });
    const target = await createUser({ agencyId });

    const res = await api({ ...demoted, agencyRole: 'OWNER' }).patch(target.id, { agencyRole: 'OWNER' });

    expect(res.status).toBe(403);
    expect((await reload(target.id)).agencyRole).toBe('MEMBER');
  });

  it('[FND-02.8] quem foi desativado não age mais, mesmo com o access ainda válido', async () => {
    const gone = await createUser({ agencyId, agencyRole: 'ADMIN', active: false });
    const res = await api(gone).activate(gone.id);
    expect(res.status).toBe(401);
    expect((await reload(gone.id)).active).toBe(false);
  });

  it.each(['patch', 'deactivate', 'activate'] as const)(
    '[FND-06.3] %s em usuário de outra agência → 404, sem alterar nada',
    async (action) => {
      const stranger = await createUser({ agencyId: await newAgency() });
      const res =
        action === 'patch'
          ? await api(owner).patch(stranger.id, { name: 'Invadido' })
          : await api(owner)[action](stranger.id);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
      expect(await reload(stranger.id)).toMatchObject({ name: stranger.name, active: true });
    },
  );

  it.each([
    ['corpo vazio', {}],
    ['e-mail no corpo', { email: 'outro@teste.local' }],
    ['active no corpo', { name: 'Fulano', active: false }],
    ['papel desconhecido', { agencyRole: 'ROOT' }],
  ])('[FND-08.1] %s → 400 VALIDATION_ERROR', async (_name, body) => {
    const target = await createUser({ agencyId });
    const res = await api(owner).patch(target.id, body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('[FND-08.1] id que não é uuid → 400', async () => {
    expect((await api(owner).patch('1 OR 1=1', { name: 'Fulano' })).status).toBe(400);
  });
});

describe('[FND-05.4] desativar e reativar', () => {
  let agencyId: string;
  let admin: Actor;

  beforeAll(async () => {
    agencyId = await newAgency();
    await createUser({ agencyId, agencyRole: 'OWNER' });
    admin = await createUser({ agencyId, agencyRole: 'ADMIN' });
  });

  it('[FND-05.4][FND-02.8][FND-10.1] desativar derruba a sessão; reativar não a devolve', async () => {
    const user = await createUser({ agencyId });
    const cookie = await signIn(user.email);

    const off = await api(admin).deactivate(user.id);
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ id: user.id, status: 'INACTIVE' });
    expect((await refresh(cookie)).status).toBe(401);

    const on = await api(admin).activate(user.id);
    expect(on.status).toBe(200);
    expect(on.body.status).toBe('ACTIVE');
    expect((await refresh(cookie)).status).toBe(401);

    expect((await logsAbout(user.id)).map((r) => [r.action, r.userId])).toEqual([
      ['auth.login', user.id],
      ['user.deactivated', admin.id],
      ['user.activated', admin.id],
    ]);
  });

  it('[FND-05.4] repetir é inofensivo e não duplica a auditoria', async () => {
    const user = await createUser({ agencyId });
    await api(admin).deactivate(user.id);
    expect((await api(admin).deactivate(user.id)).status).toBe(200);
    await api(admin).activate(user.id);
    expect((await api(admin).activate(user.id)).status).toBe(200);

    expect((await logsAbout(user.id)).map((r) => r.action)).toEqual(['user.deactivated', 'user.activated']);
  });
});

describe('[FND-05.8] último OWNER ativo', () => {
  it.each([
    ['rebaixar', (actor: Actor) => api(actor).patch(actor.id, { agencyRole: 'ADMIN' })],
    ['desativar', (actor: Actor) => api(actor).deactivate(actor.id)],
  ])('[FND-05.8] %s o único → 409 LAST_OWNER', async (_name, act) => {
    const agencyId = await newAgency();
    const owner = await createUser({ agencyId, agencyRole: 'OWNER' });
    // Nem o inativo nem o de convite pendente contam: nenhum dos dois consegue entrar.
    await createUser({ agencyId, agencyRole: 'OWNER', active: false });
    await createUser({ agencyId, agencyRole: 'OWNER', accepted: false });

    const res = await act(owner);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('LAST_OWNER');
    expect(await reload(owner.id)).toMatchObject({ agencyRole: 'OWNER', active: true });
    expect(await logsAbout(owner.id)).toEqual([]);
  });

  it('[FND-05.8] com um único OWNER, dá para desativar um OWNER de convite pendente', async () => {
    const agencyId = await newAgency();
    const owner = await createUser({ agencyId, agencyRole: 'OWNER' });
    const invited = await createUser({ agencyId, agencyRole: 'OWNER', accepted: false });

    expect((await api(owner).deactivate(invited.id)).status).toBe(200);
  });

  it('[FND-05.8] com dois OWNERs, um sai', async () => {
    const agencyId = await newAgency();
    const first = await createUser({ agencyId, agencyRole: 'OWNER' });
    const second = await createUser({ agencyId, agencyRole: 'OWNER' });

    expect((await api(first).patch(second.id, { agencyRole: 'ADMIN' })).status).toBe(200);
    expect(await activeOwners(agencyId)).toBe(1);
  });

  it.each([
    ['rebaixar', (actor: Actor) => api(actor).patch(actor.id, { agencyRole: 'MEMBER' })],
    ['desativar', (actor: Actor) => api(actor).deactivate(actor.id)],
  ])('[FND-05.8] duas requisições concorrentes para %s deixam sempre um OWNER', async (_name, act) => {
    for (let round = 0; round < 5; round++) {
      await redis.flushdb();
      const agencyId = await newAgency();
      const owners = [
        await createUser({ agencyId, agencyRole: 'OWNER' }),
        await createUser({ agencyId, agencyRole: 'OWNER' }),
      ];

      const results = await Promise.all(owners.map(act));

      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(results.find((r) => r.status === 409)!.body.error.code).toBe('LAST_OWNER');
      expect(await activeOwners(agencyId)).toBe(1);
    }
  });

  it('[FND-05.8][FND-05.9] dois OWNERs rebaixando um ao outro ao mesmo tempo: só um consegue', async () => {
    for (let round = 0; round < 5; round++) {
      await redis.flushdb();
      const agencyId = await newAgency();
      const a = await createUser({ agencyId, agencyRole: 'OWNER' });
      const b = await createUser({ agencyId, agencyRole: 'OWNER' });

      const results = await Promise.all([
        api(a).patch(b.id, { agencyRole: 'MEMBER' }),
        api(b).patch(a.id, { agencyRole: 'MEMBER' }),
      ]);

      expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
      expect(await activeOwners(agencyId)).toBe(1);
    }
  });
});

describe('[FND-03.6] redefinir as 2 etapas', () => {
  const CLEARED = { totpSecret: null, totpEnabledAt: null, totpLastStep: null };

  it('[FND-03.6][FND-10.1] OWNER limpa o segredo, derruba as sessões e fica registrado', async () => {
    const agencyId = await newAgency();
    const owner = await createUser({ agencyId, agencyRole: 'OWNER' });
    const target = await createUser({ agencyId });
    const cookie = await signIn(target.email);
    await db.user.update({
      where: { id: target.id },
      data: { totpSecret: cipher.encrypt(newTotpSecret()), totpEnabledAt: new Date(), totpLastStep: 1 },
    });

    const res = await api(owner).resetTotp(target.id);

    expect(res.status).toBe(204);
    expect(await reload(target.id)).toMatchObject(CLEARED);
    expect((await refresh(cookie)).status).toBe(401);
    const [row] = await logsAbout(target.id, 'auth.totp_reset');
    expect(row).toMatchObject({ agencyId, userId: owner.id, entity: 'user', data: { source: 'api' } });
    expect(row!.ipHash).toBeTruthy();
  });

  it('[FND-03.6] ADMIN não redefine', async () => {
    const agencyId = await newAgency();
    const admin = await createUser({ agencyId, agencyRole: 'ADMIN' });
    const target = await createUser({ agencyId, totp: true });

    expect((await api(admin).resetTotp(target.id)).status).toBe(403);
    expect((await reload(target.id)).totpEnabledAt).not.toBeNull();
  });

  it('[FND-03.6] nem ADMIN com token antigo de OWNER', async () => {
    const agencyId = await newAgency();
    const admin = await createUser({ agencyId, agencyRole: 'ADMIN' });
    const target = await createUser({ agencyId, totp: true });

    expect((await api({ ...admin, agencyRole: 'OWNER' }).resetTotp(target.id)).status).toBe(403);
  });

  it('[FND-03.6] é para outro usuário: a própria conta sai só com o código', async () => {
    const agencyId = await newAgency();
    const owner = await createUser({ agencyId, agencyRole: 'OWNER', totp: true });

    const res = await api(owner).resetTotp(owner.id);

    expect(res.status).toBe(403);
    expect((await reload(owner.id)).totpEnabledAt).not.toBeNull();
  });

  it('[FND-06.3] usuário de outra agência → 404', async () => {
    const owner = await createUser({ agencyId: await newAgency(), agencyRole: 'OWNER' });
    const stranger = await createUser({ agencyId: await newAgency(), totp: true });

    expect((await api(owner).resetTotp(stranger.id)).status).toBe(404);
    expect((await reload(stranger.id)).totpEnabledAt).not.toBeNull();
  });

  it('[FND-03.6][FND-10.1] pela CLI: limpa, revoga e registra a origem', async () => {
    const agencyId = await newAgency();
    const owner = await createUser({ agencyId, agencyRole: 'OWNER' });
    await db.user.update({
      where: { id: owner.id },
      data: { totpSecret: cipher.encrypt(newTotpSecret()), totpEnabledAt: new Date() },
    });
    await db.refreshToken.create({
      data: {
        userId: owner.id,
        tokenHash: createHmac('sha256', 'x').update(owner.id).digest('hex'),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    // O e-mail digitado no terminal não precisa vir em minúsculas.
    expect(await resetTotpByEmail(testEnv(), `  ${owner.email.toUpperCase()} `)).toBe(true);

    expect(await reload(owner.id)).toMatchObject(CLEARED);
    expect(await db.refreshToken.count({ where: { userId: owner.id } })).toBe(0);
    const [row] = await logsAbout(owner.id, 'auth.totp_reset');
    expect(row).toMatchObject({ agencyId, userId: null, ipHash: null, data: { source: 'cli' } });
  });

  it('[FND-03.6] a CLI não escreve o e-mail na saída e sai com erro quando não acha a conta', async () => {
    const user = await createUser({ agencyId: await newAgency(), totp: true });
    const unknown = `${randomUUID()}@teste.local`;
    const output: string[] = [];
    const run = (args: string[]) => runResetTotpCli(args, testEnv(), (line) => output.push(line));

    expect(await run([user.email])).toBe(0);
    expect(await run([unknown])).toBe(1);
    expect(await run([])).toBe(1);
    expect(await run(['nao-e-email'])).toBe(1);

    expect(output).toHaveLength(4);
    expect(output.join('\n')).not.toContain(user.email);
    expect(output.join('\n')).not.toContain(unknown);
  });
});
