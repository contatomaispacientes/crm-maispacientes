/**
 * Schema da spec 13 (data-model.md, "Tabelas da spec 13"): metas e ajustes de alertas isolados por
 * RLS, CHECKs, padrões dos alertas, crm_system sem acesso e os valores novos dos enums de
 * notificação utilizáveis.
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
const UNIQUE = /unique constraint/i;
const PERMISSION_DENIED = /permission denied/i;

const goalData = (
  s: Scope,
  metric: 'POSTS' | 'REACH' | 'ENGAGEMENT_RATE' | 'FOLLOWER_GROWTH',
  target = 8,
) => ({
  locationId: s.locationId,
  metric,
  target,
  updatedBy: s.userId,
});
const alertData = (s: Scope, extra: Record<string, unknown> = {}) => ({
  locationId: s.locationId,
  updatedBy: s.userId,
  ...extra,
});

async function seedScope(agencyId: string, locationId: string): Promise<Scope> {
  const { id: userId } = await su.user.findFirstOrThrow({ where: { agencyId } });
  const s = { agencyId, locationId, userId };
  await su.locationGoal.create({ data: goalData(s, 'POSTS') });
  await su.locationAlertSettings.create({ data: alertData(s) });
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

describe('[MTA-04.2] RLS de metas e alertas', () => {
  const readAll = async () => [
    ...(await app.db.locationGoal.findMany()).map((r) => r.locationId),
    ...(await app.db.locationAlertSettings.findMany()).map((r) => r.locationId),
  ];

  it('[MTA-04.2] a sub-conta A1 lê só as metas e os alertas dela', async () => {
    const seen = await inside(a1, readAll);
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(new Set(seen)).toEqual(new Set([a1.locationId]));
  });

  it('[MTA-04.2] sem contexto, nenhuma linha', async () => {
    expect(await readAll()).toEqual([]);
  });

  it('[MTA-04.2] A1 não cria meta nem ajuste de alerta em A2 ou B1', async () => {
    for (const other of [a2, b1]) {
      await expect(
        inside(a1, () => app.db.locationGoal.create({ data: goalData(other, 'REACH') })),
      ).rejects.toThrow(RLS);
      await su.locationAlertSettings.delete({ where: { locationId: other.locationId } });
      await expect(
        inside(a1, () => app.db.locationAlertSettings.create({ data: alertData(other) })),
      ).rejects.toThrow(RLS);
      await su.locationAlertSettings.create({ data: alertData(other) });
    }
  });

  it('[MTA-04.2] A1 não altera nem apaga metas ou alertas de outra sub-conta', async () => {
    const counts = await inside(a1, async () => [
      await app.db.locationGoal.updateMany({ where: { locationId: a2.locationId }, data: { target: 99 } }),
      await app.db.locationGoal.deleteMany({ where: { locationId: b1.locationId } }),
      await app.db.locationAlertSettings.updateMany({
        where: { locationId: a2.locationId },
        data: { noPostsEnabled: false },
      }),
      await app.db.locationAlertSettings.deleteMany({ where: { locationId: b1.locationId } }),
    ]);
    expect(counts.map((r) => r.count)).toEqual([0, 0, 0, 0]);
    expect(
      await su.locationGoal.count({ where: { locationId: { in: [a2.locationId, b1.locationId] } } }),
    ).toBe(2);
  });

  it('[MTA-01.1] A1 grava, troca e remove as próprias metas e alertas', async () => {
    const result = await inside(a1, async () => {
      await app.db.locationGoal.create({ data: goalData(a1, 'ENGAGEMENT_RATE', 3.25) });
      await app.db.locationGoal.update({
        where: { locationId_metric: { locationId: a1.locationId, metric: 'POSTS' } },
        data: { target: 12 },
      });
      await app.db.locationAlertSettings.update({
        where: { locationId: a1.locationId },
        data: { noPostsDays: 7, engagementDropPct: 40 },
      });
      const goals = await app.db.locationGoal.findMany({ orderBy: { metric: 'asc' } });
      await app.db.locationGoal.delete({
        where: { locationId_metric: { locationId: a1.locationId, metric: 'ENGAGEMENT_RATE' } },
      });
      return goals;
    });
    expect(result.map((g) => [g.metric, g.target.toNumber()])).toEqual([
      ['POSTS', 12],
      ['ENGAGEMENT_RATE', 3.25],
    ]);
  });
});

describe('[MTA-01.1] limites das colunas', () => {
  it('[MTA-01.1] uma meta por indicador e alvo positivo', async () => {
    await expect(su.locationGoal.create({ data: goalData(a2, 'POSTS') })).rejects.toThrow(UNIQUE);
    await expect(su.locationGoal.create({ data: goalData(a2, 'REACH', 0) })).rejects.toThrow(CHECK);
    await expect(su.locationGoal.create({ data: goalData(a2, 'REACH', -1) })).rejects.toThrow(CHECK);
    await su.locationGoal.create({ data: goalData(a2, 'REACH', 0.1) });
  });

  it('[MTA-03.5] sem ajuste, os três alertas ligados com N = 5 e X = 30', async () => {
    const location = await su.location.create({
      data: { agencyId: t.agencyA, name: `Clínica padrão ${randomUUID().slice(0, 8)}` },
    });
    const row = await su.locationAlertSettings.create({
      data: alertData({ ...a1, locationId: location.id }),
    });
    expect(row).toMatchObject({
      noPostsEnabled: true,
      noPostsDays: 5,
      engagementDropEnabled: true,
      engagementDropPct: 30,
      goalsBehindEnabled: true,
    });
  });

  it('[MTA-03.5] N de 1 a 14 e X de 10 a 90', async () => {
    const where = { locationId: a2.locationId };
    for (const data of [
      { noPostsDays: 0 },
      { noPostsDays: 15 },
      { engagementDropPct: 9 },
      { engagementDropPct: 91 },
    ]) {
      await expect(su.locationAlertSettings.update({ where, data })).rejects.toThrow(CHECK);
    }
    await su.locationAlertSettings.update({ where, data: { noPostsDays: 14, engagementDropPct: 90 } });
    await su.locationAlertSettings.update({ where, data: { noPostsDays: 1, engagementDropPct: 10 } });
  });
});

describe('[MTA-03.4] valores novos dos enums de notificação', () => {
  it('[MTA-03.4] notificação de alerta e preferência com o grupo ALERTS', async () => {
    const userId = a1.userId;
    for (const kind of ['NO_POSTS_SCHEDULED', 'ENGAGEMENT_DROP', 'GOALS_BEHIND'] as const) {
      await su.notification.create({
        data: {
          agencyId: a1.agencyId,
          userId,
          locationId: a1.locationId,
          kind,
          data: {},
          dedupeKey: `${kind}:${randomUUID()}`,
        },
      });
    }
    await su.notificationPreference.upsert({
      where: { userId },
      create: { userId, agencyId: a1.agencyId, emailDisabled: ['ALERTS'] },
      update: { emailDisabled: ['ALERTS'] },
    });
    expect(await su.notificationPreference.findUniqueOrThrow({ where: { userId } })).toMatchObject({
      emailDisabled: ['ALERTS'],
    });
  });
});

describe('[MTA-04.2] crm_system sem acesso', () => {
  type Attempt = (db: PrismaClient) => Promise<unknown>;
  const denied: [string, Attempt][] = [
    ['metas', (db) => db.$queryRaw`SELECT location_id FROM location_goals`],
    ['alertas', (db) => db.$queryRaw`SELECT location_id FROM location_alert_settings`],
    ['escrita', (db) => db.$executeRaw`DELETE FROM location_goals`],
  ];

  it.each(denied)('[MTA-04.2] %s é negado', async (_name, attempt) => {
    await expect(attempt(system)).rejects.toThrow(PERMISSION_DENIED);
  });

  it('[MTA-NF2] a varredura lê as colunas de locations que precisa', async () => {
    const rows = await system.$queryRaw<{ id: string }[]>`
      SELECT id, agency_id, timezone, status FROM locations WHERE id = ${a1.locationId}::uuid`;
    expect(rows).toHaveLength(1);
  });
});
