/** Sub-contas e membros (FND-04, FND-05.5, FND-06.1, FND-06.2) contra Postgres e Redis reais. */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { superClient } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;

type AgencyRole = 'OWNER' | 'ADMIN' | 'MEMBER';
interface Actor {
  id: string;
  agencyId: string;
  agencyRole: AgencyRole;
}

async function newAgency() {
  const id = randomUUID();
  await db.agency.create({ data: { id, name: `Agência ${id}` } });
  return id;
}

const createUser = (
  agencyId: string,
  agencyRole: AgencyRole = 'MEMBER',
  name = `Pessoa ${randomUUID().slice(0, 8)}`,
) => db.user.create({ data: { agencyId, name, agencyRole, email: `${randomUUID()}@teste.local` } });

const createLocation = (agencyId: string, name = `Clínica ${randomUUID().slice(0, 8)}`, archived = false) =>
  db.location.create({ data: { agencyId, name, status: archived ? 'ARCHIVED' : 'ACTIVE' } });

const link = (
  location: { id: string; agencyId: string },
  user: { id: string },
  role: 'MANAGER' | 'EDITOR' | 'VIEWER' = 'VIEWER',
) =>
  db.locationUser.create({
    data: { locationId: location.id, agencyId: location.agencyId, userId: user.id, role },
  });

function api(actor: Actor) {
  const token = new JwtService().sign(
    { sub: actor.id, agencyId: actor.agencyId, agencyRole: actor.agencyRole, scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
  const call = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string) => {
    const client = request(app.getHttpServer());
    return client[method](`/api/v1/locations${path}`).set('Authorization', `Bearer ${token}`);
  };
  return {
    list: (query: Record<string, string | number> = {}) => call('get', '').query(query),
    create: (body: object) => call('post', '').send(body),
    get: (id: string) => call('get', `/${id}`),
    patch: (id: string, body: object) => call('patch', `/${id}`).send(body),
    archive: (id: string) => call('post', `/${id}/archive`),
    unarchive: (id: string) => call('post', `/${id}/unarchive`),
    members: (id: string) => call('get', `/${id}/members`),
    putMember: (id: string, userId: string, body: object) =>
      call('put', `/${id}/members/${userId}`).send(body),
    removeMember: (id: string, userId: string) => call('delete', `/${id}/members/${userId}`),
  };
}

const logs = (agencyId: string) =>
  db.auditLog.findMany({ where: { agencyId }, orderBy: [{ createdAt: 'asc' }] });

const names = (res: request.Response) => (res.body.items as Array<{ name: string }>).map((l) => l.name);

beforeAll(async () => {
  db = superClient();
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
  await db.$disconnect();
});

describe('[FND-04] sub-contas', () => {
  let agencyId: string;
  let owner: Awaited<ReturnType<typeof createUser>>;
  let admin: Awaited<ReturnType<typeof createUser>>;

  beforeEach(async () => {
    agencyId = await newAgency();
    owner = await createUser(agencyId, 'OWNER');
    admin = await createUser(agencyId, 'ADMIN');
  });

  it('[FND-04.1][FND-10.1] OWNER e ADMIN criam, renomeiam e trocam o fuso, com auditoria', async () => {
    const created = await api(owner).create({ name: '  Clínica Sorriso  ' });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      id: expect.any(String),
      name: 'Clínica Sorriso',
      timezone: 'America/Sao_Paulo',
      status: 'ACTIVE',
      createdAt: expect.any(String),
    });
    const { id } = created.body as { id: string };

    const updated = await api(admin).patch(id, { name: 'Clínica Riso', timezone: 'America/Manaus' });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ id, name: 'Clínica Riso', timezone: 'America/Manaus' });
    // Repetir sem mudar nada não gera linha de auditoria.
    expect((await api(admin).patch(id, { name: 'Clínica Riso' })).status).toBe(200);

    const rows = await logs(agencyId);
    expect(rows.map((r) => [r.action, r.entityId, r.locationId, r.userId])).toEqual([
      ['location.created', id, id, owner.id],
      ['location.updated', id, id, admin.id],
    ]);
    expect(rows[1]!.data).toEqual({
      before: { name: 'Clínica Sorriso', timezone: 'America/Sao_Paulo' },
      after: { name: 'Clínica Riso', timezone: 'America/Manaus' },
    });
  });

  it('[FND-04.1] MEMBER não cria, não altera e não arquiva', async () => {
    const location = await createLocation(agencyId);
    const member = await createUser(agencyId);
    await link(location, member, 'MANAGER');

    for (const res of [
      await api(member).create({ name: 'Outra' }),
      await api(member).patch(location.id, { name: 'Outra' }),
      await api(member).archive(location.id),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
  });

  it.each([
    ['curto demais', { name: 'a' }],
    ['longo demais', { name: 'a'.repeat(121) }],
    ['com campo desconhecido', { name: 'Clínica', status: 'ARCHIVED' }],
  ])('[FND-04.2] nome %s → 400 VALIDATION_ERROR', async (_label, body) => {
    const res = await api(owner).create(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('[FND-04.2] nome repetido entre as ativas, sem diferenciar maiúsculas → LOCATION_NAME_TAKEN', async () => {
    await createLocation(agencyId, 'Clínica Única');
    const other = await createLocation(agencyId, 'Clínica Dois');

    for (const res of [
      await api(owner).create({ name: 'clínica única' }),
      await api(owner).patch(other.id, { name: 'CLÍNICA ÚNICA' }),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('LOCATION_NAME_TAKEN');
    }
    // Outra agência pode usar o mesmo nome.
    const outsider = await createUser(await newAgency(), 'OWNER');
    expect((await api(outsider).create({ name: 'Clínica Única' })).status).toBe(201);
  });

  it('[FND-04.2] o nome de uma arquivada fica livre, e reativar com o nome já usado é recusado', async () => {
    const old = await createLocation(agencyId, 'Clínica Antiga', true);
    expect((await api(owner).create({ name: 'Clínica Antiga' })).status).toBe(201);

    const res = await api(owner).unarchive(old.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('LOCATION_NAME_TAKEN');
  });

  it('[FND-04.3] fuso que não é IANA → 400, na criação e na alteração', async () => {
    const location = await createLocation(agencyId);
    for (const res of [
      await api(owner).create({ name: 'Clínica Fuso', timezone: 'America/Gotham' }),
      await api(owner).patch(location.id, { timezone: '+03:00' }),
    ]) {
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('[FND-04.4][FND-10.1] arquivar e reativar mantém os dados e registra na auditoria', async () => {
    const location = await createLocation(agencyId);
    const member = await createUser(agencyId);
    await link(location, member, 'EDITOR');

    const archived = await api(owner).archive(location.id);
    expect(archived.status).toBe(200);
    expect(archived.body.status).toBe('ARCHIVED');
    expect(await db.locationUser.count({ where: { locationId: location.id } })).toBe(1);

    const restored = await api(owner).unarchive(location.id);
    expect(restored.status).toBe(200);
    expect(restored.body.status).toBe('ACTIVE');
    // Reativar uma ativa não faz nada.
    expect((await api(owner).unarchive(location.id)).status).toBe(200);

    expect((await logs(agencyId)).map((r) => [r.action, r.locationId])).toEqual([
      ['location.archived', location.id],
      ['location.unarchived', location.id],
    ]);
  });

  it('[FND-04.4] arquivada aceita leitura e recusa toda escrita com LOCATION_ARCHIVED', async () => {
    const location = await createLocation(agencyId, 'Clínica Fechada', true);
    const member = await createUser(agencyId);
    await link(location, member, 'MANAGER');

    expect((await api(owner).get(location.id)).status).toBe(200);
    expect((await api(member).members(location.id)).status).toBe(200);
    for (const res of [
      await api(owner).patch(location.id, { name: 'Novo nome' }),
      await api(owner).archive(location.id),
      await api(owner).putMember(location.id, member.id, { role: 'VIEWER' }),
      await api(owner).removeMember(location.id, member.id),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('LOCATION_ARCHIVED');
    }
  });

  it('[FND-04.4] sem filtro de status, a lista (a do seletor) não traz arquivadas', async () => {
    await createLocation(agencyId, 'Aberta');
    await createLocation(agencyId, 'Fechada', true);

    expect(names(await api(owner).list())).toEqual(['Aberta']);
    expect(names(await api(owner).list({ status: 'ARCHIVED' }))).toEqual(['Fechada']);
  });

  it('[FND-04.5] OWNER e ADMIN veem todas da agência; MEMBER só as vinculadas', async () => {
    const a = await createLocation(agencyId, 'Alfa');
    await createLocation(agencyId, 'Beta');
    await createLocation(await newAgency(), 'De outra agência');
    const member = await createUser(agencyId);
    await link(a, member);
    const loner = await createUser(agencyId);

    for (const actor of [owner, admin]) {
      const res = await api(actor).list();
      expect(res.body.total).toBe(2);
      expect(names(res)).toEqual(['Alfa', 'Beta']);
    }
    const mine = await api(member).list();
    expect(mine.body).toMatchObject({ total: 1, page: 1, pageSize: 20 });
    expect(names(mine)).toEqual(['Alfa']);
    expect((await api(loner).list()).body).toMatchObject({ total: 0, items: [] });
  });

  it('[FND-04.5] busca literal por nome e paginação', async () => {
    await createLocation(agencyId, 'Odonto 100%');
    await createLocation(agencyId, 'Odonto Centro');
    await createLocation(agencyId, 'Pediatria');

    expect(names(await api(owner).list({ search: 'odonto' }))).toEqual(['Odonto 100%', 'Odonto Centro']);
    expect(names(await api(owner).list({ search: '%' }))).toEqual(['Odonto 100%']);
    const second = await api(owner).list({ page: 2, pageSize: 2 });
    expect(second.body.total).toBe(3);
    expect(names(second)).toEqual(['Pediatria']);
  });

  it('[FND-06.1][FND-06.2] ler a sub-conta devolve o papel efetivo', async () => {
    const location = await createLocation(agencyId);
    const member = await createUser(agencyId);
    await link(location, member, 'EDITOR');

    for (const [actor, myRole] of [
      [owner, 'MANAGER'],
      [admin, 'MANAGER'],
      [member, 'EDITOR'],
    ] as const) {
      const res = await api(actor).get(location.id);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id: location.id, name: location.name, myRole });
    }
  });

  it.each([
    ['uuid inválido', () => 'nao-e-uuid'],
    ['inexistente', () => randomUUID()],
  ])('[FND-06.2] sub-conta com %s → 404 LOCATION_NOT_FOUND', async (_label, id) => {
    const res = await api(owner).get(id());
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('LOCATION_NOT_FOUND');
  });

  it('[FND-06.2] MEMBER sem vínculo → 404, mesmo na própria agência', async () => {
    const location = await createLocation(agencyId);
    const res = await api(await createUser(agencyId)).get(location.id);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('LOCATION_NOT_FOUND');
  });
});

describe('[FND-05.5] membros da sub-conta', () => {
  let agencyId: string;
  let owner: Awaited<ReturnType<typeof createUser>>;
  let location: Awaited<ReturnType<typeof createLocation>>;

  beforeEach(async () => {
    agencyId = await newAgency();
    owner = await createUser(agencyId, 'OWNER');
    location = await createLocation(agencyId);
  });

  it('[FND-05.5][FND-10.1] incluir, trocar o papel e remover, com auditoria', async () => {
    const member = await createUser(agencyId, 'MEMBER', 'Marina');

    const added = await api(owner).putMember(location.id, member.id, { role: 'VIEWER' });
    expect(added.status).toBe(200);
    expect(added.body).toEqual({
      userId: member.id,
      name: 'Marina',
      email: member.email,
      status: 'PENDING',
      role: 'VIEWER',
    });
    const changed = await api(owner).putMember(location.id, member.id, { role: 'MANAGER' });
    expect(changed.body.role).toBe('MANAGER');
    // O mesmo papel de novo não gera auditoria.
    expect((await api(owner).putMember(location.id, member.id, { role: 'MANAGER' })).status).toBe(200);
    expect((await api(owner).members(location.id)).body).toEqual([changed.body]);

    expect((await api(owner).removeMember(location.id, member.id)).status).toBe(204);
    expect((await api(owner).members(location.id)).body).toEqual([]);
    expect((await api(member).get(location.id)).status).toBe(404);

    const rows = await logs(agencyId);
    expect(rows.map((r) => [r.action, r.entityId, r.locationId])).toEqual([
      ['member.upserted', member.id, location.id],
      ['member.upserted', member.id, location.id],
      ['member.removed', member.id, location.id],
    ]);
    expect(rows.map((r) => r.data)).toEqual([
      { before: null, after: { role: 'VIEWER' } },
      { before: { role: 'VIEWER' }, after: { role: 'MANAGER' } },
      { before: { role: 'MANAGER' } },
    ]);
  });

  it('[FND-05.5] a lista vem em ordem de nome e só com os vinculados desta sub-conta', async () => {
    const zoe = await createUser(agencyId, 'MEMBER', 'Zoe');
    const ana = await createUser(agencyId, 'MEMBER', 'Ana');
    const other = await createUser(agencyId, 'MEMBER', 'Outra');
    await link(location, zoe, 'EDITOR');
    await link(location, ana, 'VIEWER');
    await link(await createLocation(agencyId), other);

    const res = await api(ana).members(location.id);
    expect(res.status).toBe(200);
    expect((res.body as Array<{ name: string }>).map((m) => m.name)).toEqual(['Ana', 'Zoe']);
  });

  it.each(['OWNER', 'ADMIN'] as const)('[FND-05.5] vincular %s → 409 MEMBER_ONLY', async (role) => {
    const target = await createUser(agencyId, role);
    const res = await api(owner).putMember(location.id, target.id, { role: 'EDITOR' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('MEMBER_ONLY');
    expect(await db.locationUser.count({ where: { locationId: location.id } })).toBe(0);
  });

  it('[FND-05.5] usuário inexistente, ou vínculo que não existe → 404 NOT_FOUND', async () => {
    const unlinked = await createUser(agencyId);
    for (const res of [
      await api(owner).putMember(location.id, randomUUID(), { role: 'EDITOR' }),
      await api(owner).removeMember(location.id, unlinked.id),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    }
  });

  it('[FND-05.5] papel fora da lista ou userId inválido → 400', async () => {
    const member = await createUser(agencyId);
    for (const res of [
      await api(owner).putMember(location.id, member.id, { role: 'OWNER' }),
      await api(owner).putMember(location.id, 'nao-e-uuid', { role: 'EDITOR' }),
    ]) {
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('[FND-05.5] MANAGER não mexe nos membros (só OWNER/ADMIN)', async () => {
    const manager = await createUser(agencyId);
    await link(location, manager, 'MANAGER');
    for (const res of [
      await api(manager).putMember(location.id, manager.id, { role: 'EDITOR' }),
      await api(manager).removeMember(location.id, manager.id),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
  });
});
