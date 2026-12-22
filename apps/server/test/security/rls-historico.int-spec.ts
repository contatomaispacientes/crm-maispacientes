/**
 * Schema da spec 15 (data-model.md, "Tabelas da spec 15"): importações isoladas por RLS e presas à
 * conta da mesma sub-conta, uma ativa por conta, CHECKs, a marca `native` dos posts, o único
 * (account_id, external_id) dos destinos, as colunas novas e o que o crm_system consegue ler.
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
  accountId: string;
  /** Conta sem importação ativa, para inserir. */
  freeAccountId: string;
  importId: string;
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
const FK = /foreign key/i;
const PERMISSION_DENIED = /permission denied/i;
const SINCE = new Date('2025-12-01T00:00:00Z');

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

const importData = (
  s: Pick<Scope, 'locationId' | 'userId'>,
  accountId: string,
  extra: Record<string, unknown> = {},
) => ({
  locationId: s.locationId,
  accountId,
  since: SINCE,
  requestedBy: s.userId,
  ...extra,
});

async function seedScope(agencyId: string, locationId: string): Promise<Scope> {
  const { id: userId } = await su.user.findFirstOrThrow({ where: { agencyId } });
  const { id: accountId } = await su.socialAccount.create({ data: accountData(locationId) });
  const { id: freeAccountId } = await su.socialAccount.create({ data: accountData(locationId) });
  const { id: importId } = await su.historyImport.create({
    data: importData({ locationId, userId }, accountId),
  });
  return { agencyId, locationId, userId, accountId, freeAccountId, importId };
}

const inside = <T>(s: Scope, fn: () => Promise<T>) =>
  runInTenant({ agencyId: s.agencyId, locationId: s.locationId }, fn);

const newPost = (s: Scope, extra: Record<string, unknown> = {}) =>
  su.post.create({ data: { locationId: s.locationId, caption: 'Legenda', createdBy: s.userId, ...extra } });

const newTarget = async (s: Scope, accountId: string, externalId: string | null) => {
  const { id: postId } = await newPost(s, { native: true });
  return su.postTarget.create({
    data: {
      postId,
      locationId: s.locationId,
      accountId,
      platform: 'INSTAGRAM',
      format: 'PHOTO',
      status: 'PUBLISHED',
      publishedAt: new Date(),
      externalId,
    },
  });
};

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

describe('[HIS-05.2] RLS de history_imports', () => {
  it('[HIS-05.2] a sub-conta A1 lê só as importações dela', async () => {
    const seen = await inside(a1, () => app.db.historyImport.findMany());
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(new Set(seen.map((r) => r.locationId))).toEqual(new Set([a1.locationId]));
  });

  it('[HIS-05.2] A1 não acha a importação de A2 nem a de B1 pelo id', async () => {
    for (const other of [a2, b1]) {
      expect(
        await inside(a1, () => app.db.historyImport.findUnique({ where: { id: other.importId } })),
      ).toBeNull();
    }
  });

  it('[HIS-05.2] sem contexto, nenhuma linha', async () => {
    expect(await app.db.historyImport.findMany()).toEqual([]);
  });

  it('[HIS-05.2] A1 não cria importação em A2 ou B1', async () => {
    for (const other of [a2, b1]) {
      await expect(
        inside(a1, () => app.db.historyImport.create({ data: importData(other, other.freeAccountId) })),
      ).rejects.toThrow(RLS);
    }
  });

  it('[HIS-05.2] A1 não cancela nem apaga importação de outra sub-conta', async () => {
    const counts = await inside(a1, async () => [
      await app.db.historyImport.updateMany({
        where: { id: a2.importId },
        data: { status: 'CANCELED' },
      }),
      await app.db.historyImport.deleteMany({ where: { id: b1.importId } }),
    ]);
    expect(counts.map((r) => r.count)).toEqual([0, 0]);
    expect(await su.historyImport.findUniqueOrThrow({ where: { id: a2.importId } })).toMatchObject({
      status: 'QUEUED',
    });
  });

  it('[HIS-05.2] importação não aponta para conta de outra sub-conta (FK composta)', async () => {
    await expect(su.historyImport.create({ data: importData(a1, b1.freeAccountId) })).rejects.toThrow(FK);
  });

  it('[HIS-05.3] A1 cria, atualiza e conclui a própria importação', async () => {
    const row = await inside(a1, async () => {
      const created = await app.db.historyImport.create({
        data: importData(a1, a1.freeAccountId, { auto: true }),
      });
      return app.db.historyImport.update({
        where: { id: created.id },
        data: {
          status: 'DONE',
          cursor: 'QVFIUmxx',
          postsFound: 20,
          postsImported: 18,
          postsSkipped: 2,
          daysImported: 90,
          attempts: 1,
          startedAt: new Date(),
          finishedAt: new Date(),
        },
      });
    });
    expect(row).toMatchObject({ status: 'DONE', auto: true, postsImported: 18, daysImported: 90 });
  });

  it('[HIS-05.2] apagar a conta leva as importações dela (cascata)', async () => {
    const { id: accountId } = await su.socialAccount.create({ data: accountData(a2.locationId) });
    const { id } = await su.historyImport.create({ data: importData(a2, accountId) });
    await su.socialAccount.delete({ where: { id: accountId } });
    expect(await su.historyImport.findUnique({ where: { id } })).toBeNull();
  });
});

describe('[HIS-01.4] uma importação ativa por conta', () => {
  it('[HIS-01.4] a segunda importação QUEUED ou RUNNING na mesma conta é recusada', async () => {
    const { id: accountId } = await su.socialAccount.create({ data: accountData(a1.locationId) });
    const { id } = await su.historyImport.create({ data: importData(a1, accountId) });
    await expect(su.historyImport.create({ data: importData(a1, accountId) })).rejects.toThrow(UNIQUE);
    await su.historyImport.update({ where: { id }, data: { status: 'RUNNING' } });
    await expect(
      su.historyImport.create({ data: importData(a1, accountId, { status: 'QUEUED' }) }),
    ).rejects.toThrow(UNIQUE);
  });

  it('[HIS-01.4] terminada a anterior, uma nova pode começar; terminadas não contam', async () => {
    const { id: accountId } = await su.socialAccount.create({ data: accountData(a1.locationId) });
    for (const status of ['DONE', 'PARTIAL', 'FAILED', 'CANCELED'] as const) {
      await su.historyImport.create({ data: importData(a1, accountId, { status }) });
    }
    await su.historyImport.create({ data: importData(a1, accountId) });
    expect(await su.historyImport.count({ where: { accountId } })).toBe(5);
  });

  it('[HIS-01.4] contas diferentes importam ao mesmo tempo', async () => {
    const { id: x } = await su.socialAccount.create({ data: accountData(a2.locationId) });
    const { id: y } = await su.socialAccount.create({ data: accountData(a2.locationId) });
    await su.historyImport.create({ data: importData(a2, x, { status: 'RUNNING' }) });
    await su.historyImport.create({ data: importData(a2, y, { status: 'RUNNING' }) });
  });

  it('[HIS-01.4] contadores não negativos e tentativas de 0 a 5', async () => {
    const where = { id: b1.importId };
    for (const data of [
      { postsFound: -1 },
      { postsImported: -1 },
      { postsSkipped: -1 },
      { daysImported: -1 },
      { attempts: -1 },
      { attempts: 6 },
    ]) {
      await expect(su.historyImport.update({ where, data })).rejects.toThrow(CHECK);
    }
    await su.historyImport.update({ where, data: { attempts: 5, postsFound: 0 } });
  });
});

describe('[HIS-02.2] posts nativos e destino único por conta e id da rede', () => {
  it('[HIS-02.2] post comum nasce com native = false', async () => {
    expect((await newPost(a1)).native).toBe(false);
  });

  it('[HIS-02.2] post nativo não pode ser de série, fila, importação CSV nem post-modelo', async () => {
    for (const extra of [
      { isSeriesTemplate: true },
      { seriesId: randomUUID() },
      { queueId: randomUUID() },
      { importId: randomUUID() },
    ]) {
      await expect(newPost(a1, { native: true, ...extra })).rejects.toThrow(CHECK);
    }
    expect((await newPost(a1, { native: true })).native).toBe(true);
  });

  it('[HIS-02.2][HIS-NF2] o mesmo id da rede não entra duas vezes na mesma conta', async () => {
    const externalId = `ig-${randomUUID()}`;
    await newTarget(a1, a1.accountId, externalId);
    await expect(newTarget(a1, a1.accountId, externalId)).rejects.toThrow(UNIQUE);
  });

  it('[HIS-02.2] o mesmo id da rede em contas diferentes pode', async () => {
    const externalId = `ig-${randomUUID()}`;
    await newTarget(a1, a1.accountId, externalId);
    await newTarget(a1, a1.freeAccountId, externalId);
    await newTarget(b1, b1.accountId, externalId);
  });

  it('[HIS-02.2] destinos sem id da rede (ainda não publicados) não colidem', async () => {
    await newTarget(a2, a2.accountId, null);
    await newTarget(a2, a2.accountId, null);
  });
});

describe('[HIS-05.3] colunas novas', () => {
  it('[HIS-05.3] assets.imported nasce false e metric_syncs.native_seen_at nasce nulo', async () => {
    expect(await su.asset.findUniqueOrThrow({ where: { id: t.assetA1 } })).toMatchObject({
      imported: false,
    });
    const sync = await su.metricSync.create({
      data: { accountId: a1.accountId, locationId: a1.locationId, nextRunAt: new Date() },
    });
    expect(sync.nativeSeenAt).toBeNull();
    const seen = new Date('2026-12-20T12:00:00Z');
    await su.metricSync.update({ where: { accountId: a1.accountId }, data: { nativeSeenAt: seen } });
    expect(
      (await su.metricSync.findUniqueOrThrow({ where: { accountId: a1.accountId } })).nativeSeenAt,
    ).toEqual(seen);
  });
});

describe('[HIS-05.3] o que o crm_system lê', () => {
  it('[HIS-NF2] a retomada lê id, sub-conta, situação e horário das importações', async () => {
    const rows = await system.$queryRaw<{ id: string }[]>`
      SELECT id, location_id, status, updated_at FROM history_imports
       WHERE status = 'RUNNING' OR id = ${a1.importId}::uuid`;
    expect(rows.length).toBeGreaterThanOrEqual(1);
  });

  type Attempt = (db: PrismaClient) => Promise<unknown>;
  const denied: [string, Attempt][] = [
    ['cursor', (db) => db.$queryRaw`SELECT "cursor" FROM history_imports`],
    ['contadores', (db) => db.$queryRaw`SELECT posts_imported FROM history_imports`],
    ['mensagem', (db) => db.$queryRaw`SELECT failure_message FROM history_imports`],
    ['conta', (db) => db.$queryRaw`SELECT account_id FROM history_imports`],
    ['posts.native', (db) => db.$queryRaw`SELECT native FROM posts`],
    ['metric_syncs.native_seen_at', (db) => db.$queryRaw`SELECT native_seen_at FROM metric_syncs`],
    ['escrita', (db) => db.$executeRaw`UPDATE history_imports SET status = 'FAILED'`],
  ];

  it.each(denied)('[HIS-05.3] %s é negado', async (_name, attempt) => {
    await expect(attempt(system)).rejects.toThrow(PERMISSION_DENIED);
  });
});
