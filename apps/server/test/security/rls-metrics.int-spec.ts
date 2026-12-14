/**
 * Schema da spec 04 (data-model.md, "Tabelas da spec 04"): as quatro tabelas de métricas isoladas
 * por RLS e presas ao destino/conta da mesma sub-conta, CHECKs, upsert sem duplicar e o que o
 * crm_system consegue ler.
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
  accountId: string;
  /** Conta sem linha de métrica, para inserir uma. */
  freeAccountId: string;
  postId: string;
  /** Destino com métricas. */
  targetId: string;
  /** Destino sem métricas, para inserir. */
  freeTargetId: string;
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
const DAY = new Date('2026-12-10T00:00:00Z');

const accountData = (locationId: string) => ({
  locationId,
  platform: 'INSTAGRAM' as const,
  authProvider: 'META_FACEBOOK' as const,
  type: 'INSTAGRAM_BUSINESS' as const,
  externalId: randomUUID(),
  name: 'Clínica',
  status: 'ACTIVE' as const,
  statusChangedAt: new Date(),
  connectedAt: new Date(),
});

const values = { views: 100, reach: 80, likes: 10, comments: 2, shares: 1, saves: null };

const metricData = (s: Pick<Scope, 'locationId'>, targetId: string) => ({
  targetId,
  locationId: s.locationId,
  stage: 'T1H' as const,
  collectedAt: new Date(),
  ...values,
});
const snapshotData = (s: Pick<Scope, 'locationId'>, targetId: string) => ({
  targetId,
  locationId: s.locationId,
  stage: 'T1H' as const,
  collectedAt: new Date(),
  ...values,
});
const dailyData = (s: Pick<Scope, 'locationId'>, accountId: string) => ({
  accountId,
  locationId: s.locationId,
  date: DAY,
  followers: 1000,
  collectedAt: new Date(),
});
const syncData = (s: Pick<Scope, 'locationId'>, accountId: string) => ({
  accountId,
  locationId: s.locationId,
  nextRunAt: new Date(),
  lastSuccessAt: new Date(),
});

async function seedScope(agencyId: string, locationId: string): Promise<Scope> {
  const { id: userId } = await su.user.findFirstOrThrow({ where: { agencyId } });
  const { id: accountId } = await su.socialAccount.create({ data: accountData(locationId) });
  const { id: freeAccountId } = await su.socialAccount.create({ data: accountData(locationId) });
  const { id: postId } = await su.post.create({
    data: { locationId, caption: 'Legenda', createdBy: userId },
  });
  const target = (account: string) =>
    su.postTarget.create({
      data: {
        postId,
        locationId,
        accountId: account,
        platform: 'INSTAGRAM',
        format: 'PHOTO',
        status: 'PUBLISHED',
        publishedAt: new Date(),
      },
    });
  const { id: targetId } = await target(accountId);
  const { id: freeTargetId } = await target(freeAccountId);
  const scope = { agencyId, locationId, accountId, freeAccountId, postId, targetId, freeTargetId };
  await su.postMetric.create({ data: metricData(scope, targetId) });
  await su.postMetricSnapshot.create({ data: snapshotData(scope, targetId) });
  await su.accountMetricsDaily.create({ data: dailyData(scope, accountId) });
  await su.metricSync.create({ data: syncData(scope, accountId) });
  return scope;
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

describe('[MET-08.2] RLS das tabelas de métricas', () => {
  const readAll = async () => {
    const db = app.db;
    const rows = [
      ...(await db.postMetric.findMany()),
      ...(await db.postMetricSnapshot.findMany()),
      ...(await db.accountMetricsDaily.findMany()),
      ...(await db.metricSync.findMany()),
    ];
    return rows.map((r) => r.locationId);
  };

  it('[MET-08.2] a sub-conta A1 lê só as métricas dela, nas quatro tabelas', async () => {
    const seen = await inside(a1, readAll);
    expect(seen).toHaveLength(4);
    expect(new Set(seen)).toEqual(new Set([a1.locationId]));
  });

  it('[MET-08.2] sem contexto, nenhuma linha', async () => {
    expect(await readAll()).toEqual([]);
  });

  it('[MET-08.2] A1 não insere métricas em A2 nem em B1', async () => {
    for (const other of [a2, b1]) {
      const attempts: (() => Promise<unknown>)[] = [
        () => app.db.postMetric.create({ data: metricData(other, other.freeTargetId) }),
        () => app.db.postMetricSnapshot.create({ data: snapshotData(other, other.freeTargetId) }),
        () => app.db.accountMetricsDaily.create({ data: dailyData(other, other.freeAccountId) }),
        () => app.db.metricSync.create({ data: syncData(other, other.freeAccountId) }),
      ];
      for (const attempt of attempts) {
        await expect(inside(a1, attempt)).rejects.toThrow(RLS);
      }
    }
  });

  it('[MET-08.2] A1 não altera nem apaga métricas de outra sub-conta', async () => {
    const counts = await inside(a1, async () => [
      await app.db.postMetric.updateMany({ where: { targetId: a2.targetId }, data: { reach: 0 } }),
      await app.db.postMetricSnapshot.deleteMany({ where: { targetId: b1.targetId } }),
      await app.db.accountMetricsDaily.updateMany({
        where: { accountId: a2.accountId },
        data: { followers: 0 },
      }),
      await app.db.metricSync.deleteMany({ where: { accountId: b1.accountId } }),
    ]);
    expect(counts.map((r) => r.count)).toEqual([0, 0, 0, 0]);
  });

  it('[MET-01.2] A1 grava e lê as métricas do próprio destino e da própria conta', async () => {
    const created = await inside(a1, async () => {
      await app.db.postMetric.create({ data: { targetId: a1.freeTargetId, locationId: a1.locationId } });
      await app.db.metricSync.create({ data: syncData(a1, a1.freeAccountId) });
      return app.db.postMetric.findUniqueOrThrow({ where: { targetId: a1.freeTargetId } });
    });
    expect(created).toMatchObject({ stage: null, failures: 0, done: false, reach: null });
    await su.postMetric.delete({ where: { targetId: a1.freeTargetId } });
    await su.metricSync.delete({ where: { accountId: a1.freeAccountId } });
  });
});

describe('[MET-08.2] métricas presas ao destino e à conta da mesma sub-conta', () => {
  const FK = /foreign key/i;

  it('[MET-08.2] destino ou conta de outra sub-conta é recusado pela FK composta, mesmo sem RLS', async () => {
    await expect(su.postMetric.create({ data: metricData(a1, a2.freeTargetId) })).rejects.toThrow(FK);
    await expect(su.postMetricSnapshot.create({ data: snapshotData(a1, b1.freeTargetId) })).rejects.toThrow(
      FK,
    );
    await expect(su.accountMetricsDaily.create({ data: dailyData(a1, a2.freeAccountId) })).rejects.toThrow(
      FK,
    );
    await expect(su.metricSync.create({ data: syncData(a1, b1.freeAccountId) })).rejects.toThrow(FK);
  });

  it('[MET-01.2] apagar o destino leva o último valor e as coletas', async () => {
    const { id: accountId } = await su.socialAccount.create({ data: accountData(a1.locationId) });
    const target = await su.postTarget.create({
      data: {
        postId: a1.postId,
        locationId: a1.locationId,
        accountId,
        platform: 'INSTAGRAM',
        format: 'PHOTO',
      },
    });
    await su.postMetric.create({ data: metricData(a1, target.id) });
    await su.postMetricSnapshot.create({ data: snapshotData(a1, target.id) });
    await su.postTarget.delete({ where: { id: target.id } });
    expect(await su.postMetric.count({ where: { targetId: target.id } })).toBe(0);
    expect(await su.postMetricSnapshot.count({ where: { targetId: target.id } })).toBe(0);
  });
});

describe('[MET-01.2] [MET-02.2] uma linha por marco e por conta e dia', () => {
  it('[MET-01.2] um snapshot por destino e marco', async () => {
    await expect(su.postMetricSnapshot.create({ data: snapshotData(a1, a1.targetId) })).rejects.toThrow(
      /unique constraint/i,
    );
    await su.postMetricSnapshot.create({ data: { ...snapshotData(a1, a1.targetId), stage: 'T24H' } });
    await su.postMetricSnapshot.delete({
      where: { targetId_stage: { targetId: a1.targetId, stage: 'T24H' } },
    });
  });

  it('[MET-02.2] nova coleta do mesmo dia substitui por coluna, sem duplicar', async () => {
    const key = { accountId_date: { accountId: a1.accountId, date: DAY } };
    await inside(a1, () =>
      app.db.accountMetricsDaily.upsert({
        where: key,
        create: { ...dailyData(a1, a1.accountId), reach: 50 },
        update: { reach: 50, collectedAt: new Date() },
      }),
    );
    const rows = await su.accountMetricsDaily.findMany({ where: { accountId: a1.accountId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ followers: 1000, reach: 50 });
  });
});

describe('[MET-01.2] limites das colunas', () => {
  it('[MET-01.2] métricas não negativas', async () => {
    await expect(
      su.postMetric.update({ where: { targetId: a1.targetId }, data: { reach: -1 } }),
    ).rejects.toThrow(CHECK);
    await expect(
      su.postMetricSnapshot.update({
        where: { targetId_stage: { targetId: a1.targetId, stage: 'T1H' } },
        data: { saves: -1 },
      }),
    ).rejects.toThrow(CHECK);
    await expect(
      su.accountMetricsDaily.update({
        where: { accountId_date: { accountId: a1.accountId, date: DAY } },
        data: { followers: -1 },
      }),
    ).rejects.toThrow(CHECK);
  });

  it('[MET-01.4] falhas de 0 a 5', async () => {
    await expect(
      su.postMetric.update({ where: { targetId: a1.targetId }, data: { failures: 6 } }),
    ).rejects.toThrow(CHECK);
    await expect(
      su.metricSync.update({ where: { accountId: a1.accountId }, data: { failures: -1 } }),
    ).rejects.toThrow(CHECK);
    await su.postMetric.update({ where: { targetId: a1.targetId }, data: { failures: 5 } });
    await su.postMetric.update({ where: { targetId: a1.targetId }, data: { failures: 0 } });
  });
});

describe('[MET-NF3] crm_system lê só ids, marcos e horários', () => {
  const PERMISSION_DENIED = /permission denied/i;

  it('[MET-NF3] lê as colunas do sweep, de todas as sub-contas', async () => {
    const sets = [
      await system.$queryRaw<{ location_id: string }[]>`
        SELECT target_id, location_id::text, stage, next_attempt_at, done FROM post_metrics`,
      await system.$queryRaw<{ location_id: string }[]>`
        SELECT account_id, location_id::text, next_run_at FROM metric_syncs`,
      await system.$queryRaw<{ location_id: string }[]>`
        SELECT id, location_id::text, published_at FROM post_targets`,
      await system.$queryRaw<{ location_id: string }[]>`
        SELECT id, location_id::text, platform FROM social_accounts`,
    ];
    for (const rows of sets) {
      expect(rows.map((r) => r.location_id)).toEqual(
        expect.arrayContaining([a1.locationId, a2.locationId, b1.locationId]),
      );
    }
  });

  type Attempt = (db: PrismaClient) => Promise<unknown>;
  const denied: [string, Attempt][] = [
    ['valores do último coletado', (db) => db.$queryRaw`SELECT reach, views FROM post_metrics`],
    ['erro da coleta do destino', (db) => db.$queryRaw`SELECT last_error FROM post_metrics`],
    ['SELECT * de post_metrics', (db) => db.$queryRaw`SELECT * FROM post_metrics`],
    ['snapshots', (db) => db.$queryRaw`SELECT target_id FROM post_metric_snapshots`],
    ['métricas diárias', (db) => db.$queryRaw`SELECT account_id FROM account_metrics_daily`],
    ['frescor da conta', (db) => db.$queryRaw`SELECT last_success_at, last_error FROM metric_syncs`],
    ['nome da conta', (db) => db.$queryRaw`SELECT name FROM social_accounts`],
    ['escrita', (db) => db.$executeRaw`UPDATE post_metrics SET done = true`],
    ['escrita no frescor', (db) => db.$executeRaw`UPDATE metric_syncs SET failures = 0`],
  ];

  it.each(denied)('[MET-NF3] %s é negado', async (_name, attempt) => {
    await expect(attempt(system)).rejects.toThrow(PERMISSION_DENIED);
  });
});
