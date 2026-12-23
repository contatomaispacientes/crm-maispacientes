/**
 * Schema da spec 16 (data-model.md, "Tabelas da spec 16"): convites de colaboração isolados por
 * RLS e presos ao destino da mesma sub-conta, CHECK do @, cascata com o destino e crm_system sem
 * acesso.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { AppPrismaService } from '../../src/prisma/app-prisma.service';
import { rawClient, seedTenants, superClient, type TenantFixture } from '../db';

interface Scope {
  agencyId: string;
  locationId: string;
  userId: string;
  targetId: string;
}

let su: PrismaClient;
let system: PrismaClient;
let app: AppPrismaService;
let t: TenantFixture;
let a1: Scope;
let a2: Scope;
let b1: Scope;

const CHECK = /check constraint/i;
const RLS = /row-level security/i;
const FK = /foreign key/i;
const PERMISSION_DENIED = /permission denied/i;

const collab = (s: Pick<Scope, 'locationId' | 'targetId'>, username: string, extra = {}) => ({
  locationId: s.locationId,
  targetId: s.targetId,
  username,
  status: 'PENDING' as const,
  checkedAt: new Date(),
  ...extra,
});

async function newTarget(locationId: string, userId: string): Promise<string> {
  const account = await su.socialAccount.create({
    data: {
      locationId,
      platform: 'INSTAGRAM',
      authProvider: 'META_FACEBOOK',
      type: 'INSTAGRAM_BUSINESS',
      externalId: randomUUID(),
      name: 'Clínica',
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  const post = await su.post.create({ data: { locationId, caption: 'Legenda', createdBy: userId } });
  const target = await su.postTarget.create({
    data: {
      postId: post.id,
      locationId,
      accountId: account.id,
      platform: 'INSTAGRAM',
      format: 'PHOTO',
      status: 'PUBLISHED',
      publishedAt: new Date(),
      externalId: randomUUID(),
      options: { collaborators: ['dra.ana'] },
    },
  });
  return target.id;
}

async function seedScope(agencyId: string, locationId: string): Promise<Scope> {
  const { id: userId } = await su.user.findFirstOrThrow({ where: { agencyId } });
  const targetId = await newTarget(locationId, userId);
  const s = { agencyId, locationId, userId, targetId };
  await su.postCollaborator.create({ data: collab(s, 'dra.ana') });
  return s;
}

const inside = <T>(s: Scope, fn: () => Promise<T>) =>
  runInTenant({ agencyId: s.agencyId, locationId: s.locationId }, fn);

beforeAll(async () => {
  su = superClient();
  system = rawClient(inject('systemDatabaseUrl'));
  app = new AppPrismaService({ DATABASE_URL: inject('databaseUrl') });
  t = await seedTenants(su);
  a1 = await seedScope(t.agencyA, t.locationA1);
  a2 = await seedScope(t.agencyA, t.locationA2);
  b1 = await seedScope(t.agencyB, t.locationB1);
});

afterAll(async () => {
  await app.onModuleDestroy();
  await Promise.all([su.$disconnect(), system.$disconnect()]);
});

describe('[COL-06.3] RLS de post_collaborators', () => {
  it('[COL-06.3] a sub-conta A1 lê só os convites dela', async () => {
    const rows = await inside(a1, () => app.db.postCollaborator.findMany());
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(new Set(rows.map((r) => r.locationId))).toEqual(new Set([a1.locationId]));
  });

  it('[COL-06.3] sem contexto, nenhuma linha', async () => {
    expect(await app.db.postCollaborator.findMany()).toEqual([]);
  });

  it('[COL-06.3] A1 não grava convite em A2 nem em B1', async () => {
    for (const other of [a2, b1]) {
      await expect(
        inside(a1, () => app.db.postCollaborator.create({ data: collab(other, 'outra.conta') })),
      ).rejects.toThrow(RLS);
    }
  });

  it('[COL-06.3] A1 não altera nem apaga convites de outra sub-conta', async () => {
    const counts = await inside(a1, async () => [
      await app.db.postCollaborator.updateMany({
        where: { locationId: a2.locationId },
        data: { status: 'ACCEPTED' },
      }),
      await app.db.postCollaborator.deleteMany({ where: { locationId: b1.locationId } }),
    ]);
    expect(counts.map((r) => r.count)).toEqual([0, 0]);
    expect(
      await su.postCollaborator.count({
        where: { locationId: { in: [a2.locationId, b1.locationId] }, status: 'PENDING' },
      }),
    ).toBe(2);
  });

  it('[COL-06.3] a FK composta recusa apontar para o destino de outra sub-conta', async () => {
    for (const other of [a2, b1]) {
      await expect(
        su.postCollaborator.create({
          data: collab({ locationId: a1.locationId, targetId: other.targetId }, 'cruzado'),
        }),
      ).rejects.toThrow(FK);
    }
  });

  it('[COL-03.1] A1 grava e atualiza o status dos próprios convites (upsert)', async () => {
    const row = await inside(a1, async () => {
      await app.db.postCollaborator.upsert({
        where: { targetId_username: { targetId: a1.targetId, username: 'dra.ana' } },
        create: collab(a1, 'dra.ana'),
        update: { status: 'ACCEPTED', checkedAt: new Date() },
      });
      return app.db.postCollaborator.findUniqueOrThrow({
        where: { targetId_username: { targetId: a1.targetId, username: 'dra.ana' } },
      });
    });
    expect(row.status).toBe('ACCEPTED');
  });
});

describe('[COL-03.1] limites das colunas', () => {
  it('[COL-03.1] aceita @ válidos e os quatro status', async () => {
    const statuses = ['PENDING', 'ACCEPTED', 'DECLINED', 'UNKNOWN'] as const;
    const names = ['a', 'clinica_sp', 'dr.joao.silva', '0123456789012345678901234567_9'];
    for (const [i, username] of names.entries()) {
      await su.postCollaborator.create({ data: collab(a2, username, { status: statuses[i] }) });
    }
  });

  it.each([
    ['vazio', ''],
    ['maiúsculas', 'Dra.Ana'],
    ['com @', '@dra.ana'],
    ['ponto no início', '.dra'],
    ['ponto no fim', 'dra.'],
    ['ponto duplo', 'dra..ana'],
    ['31 caracteres', 'a'.repeat(31)],
    ['espaço', 'dra ana'],
    ['hífen', 'dra-ana'],
  ])('[COL-03.1] recusa @ inválido: %s', async (_name, username) => {
    await expect(su.postCollaborator.create({ data: collab(a2, username) })).rejects.toThrow(CHECK);
  });

  it('[COL-03.1] apagar o destino apaga os convites (cascata)', async () => {
    const targetId = await newTarget(a1.locationId, a1.userId);
    await su.postCollaborator.create({ data: collab({ locationId: a1.locationId, targetId }, 'sumira') });
    await su.postTarget.delete({ where: { id: targetId } });
    expect(await su.postCollaborator.count({ where: { targetId } })).toBe(0);
  });
});

describe('[COL-06.3] crm_system sem acesso', () => {
  type Attempt = (db: PrismaClient) => Promise<unknown>;
  const denied: [string, Attempt][] = [
    ['leitura', (db) => db.$queryRaw`SELECT target_id FROM post_collaborators`],
    ['escrita', (db) => db.$executeRaw`DELETE FROM post_collaborators`],
  ];

  it.each(denied)('[COL-06.3] %s é negada', async (_name, attempt) => {
    await expect(attempt(system)).rejects.toThrow(PERMISSION_DENIED);
  });
});
