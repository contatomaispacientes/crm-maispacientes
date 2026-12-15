/**
 * Schema da spec 06 (data-model.md, "Tabelas da spec 06"): séries e importações isoladas por RLS,
 * presas a posts da mesma sub-conta, CHECKs, ocorrência única por série e instante, e o que o
 * crm_system consegue ler.
 */
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { AppPrismaService } from '../../src/prisma/app-prisma.service';
import { rawClient, seedTenants, superClient, type TenantFixture } from '../db';

interface Scope {
  agencyId: string;
  locationId: string;
  userId: string;
  /** Post-modelo da série. */
  templateId: string;
  seriesId: string;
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
const FK = /foreign key/i;
const UNIQUE = /unique constraint/i;
const DAY = (date: string) => new Date(`${date}T00:00:00Z`);

const seriesData = (s: Pick<Scope, 'locationId' | 'userId'>, templatePostId: string) => ({
  locationId: s.locationId,
  templatePostId,
  weekdays: [2, 4],
  minuteOfDay: 9 * 60,
  startsOn: DAY('2027-01-05'),
  materializedUntil: DAY('2027-01-05'),
  createdBy: s.userId,
});
const importData = (s: Pick<Scope, 'locationId' | 'userId'>) => ({
  locationId: s.locationId,
  fileName: 'pauta.csv',
  mode: 'DRAFTS' as const,
  rowCount: 3,
  createdCount: 2,
  scheduledCount: 0,
  createdBy: s.userId,
});

async function newPost(s: Pick<Scope, 'locationId' | 'userId'>, extra: Record<string, unknown> = {}) {
  const { id } = await su.post.create({
    data: { locationId: s.locationId, caption: 'Legenda', createdBy: s.userId, ...extra },
  });
  return id;
}

async function seedScope(agencyId: string, locationId: string): Promise<Scope> {
  const { id: userId } = await su.user.findFirstOrThrow({ where: { agencyId } });
  const base = { locationId, userId };
  const templateId = await newPost(base, { isSeriesTemplate: true });
  const { id: seriesId } = await su.postSeries.create({ data: seriesData(base, templateId) });
  const { id: importId } = await su.postImport.create({ data: importData(base) });
  await newPost(base, { seriesId, seriesOccurrence: new Date('2027-01-05T12:00:00Z') });
  await newPost(base, { importId });
  return { agencyId, locationId, userId, templateId, seriesId, importId };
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

describe('[LOP-05.2] RLS de séries e importações', () => {
  const readAll = async () => [
    ...(await app.db.postSeries.findMany()).map((r) => r.locationId),
    ...(await app.db.postImport.findMany()).map((r) => r.locationId),
  ];

  it('[LOP-05.2] a sub-conta A1 lê só as séries e importações dela', async () => {
    const seen = await inside(a1, readAll);
    expect(seen).toHaveLength(2);
    expect(new Set(seen)).toEqual(new Set([a1.locationId]));
  });

  it('[LOP-05.2] sem contexto, nenhuma linha', async () => {
    expect(await readAll()).toEqual([]);
  });

  it('[LOP-05.2] A1 não cria série nem importação em A2 ou B1', async () => {
    for (const other of [a2, b1]) {
      const template = await newPost(other, { isSeriesTemplate: true });
      await expect(
        inside(a1, () => app.db.postSeries.create({ data: seriesData(other, template) })),
      ).rejects.toThrow(RLS);
      await expect(inside(a1, () => app.db.postImport.create({ data: importData(other) }))).rejects.toThrow(
        RLS,
      );
    }
  });

  it('[LOP-05.2] A1 não altera nem apaga série ou importação de outra sub-conta', async () => {
    const counts = await inside(a1, async () => [
      await app.db.postSeries.updateMany({ where: { id: a2.seriesId }, data: { endedAt: new Date() } }),
      await app.db.postSeries.deleteMany({ where: { id: b1.seriesId } }),
      await app.db.postImport.updateMany({ where: { id: a2.importId }, data: { undoneAt: new Date() } }),
      await app.db.postImport.deleteMany({ where: { id: b1.importId } }),
    ]);
    expect(counts.map((r) => r.count)).toEqual([0, 0, 0, 0]);
  });

  it('[LOP-05.2] A1 grava e lê a própria série e importação', async () => {
    const template = await newPost(a1, { isSeriesTemplate: true });
    const created = await inside(a1, async () => {
      const series = await app.db.postSeries.create({ data: seriesData(a1, template) });
      await app.db.postImport.create({ data: importData(a1) });
      return series;
    });
    expect(created).toMatchObject({ weekdays: [2, 4], minuteOfDay: 540, untilOn: null, endedAt: null });
    await su.postSeries.delete({ where: { id: created.id } });
  });
});

describe('[LOP-05.2] presas a posts da mesma sub-conta', () => {
  it('[LOP-05.2] modelo, série ou importação de outra sub-conta é recusado pela FK composta, mesmo sem RLS', async () => {
    const template = await newPost(a1, { isSeriesTemplate: true });
    await expect(
      su.postSeries.create({ data: { ...seriesData(a1, template), locationId: a2.locationId } }),
    ).rejects.toThrow(FK);
    await expect(newPost(a1, { seriesId: b1.seriesId, seriesOccurrence: new Date() })).rejects.toThrow(FK);
    await expect(newPost(a1, { importId: a2.importId })).rejects.toThrow(FK);
  });

  it('[LOP-03.5] apagar a série solta as ocorrências sem apagá-las', async () => {
    const template = await newPost(a1, { isSeriesTemplate: true });
    const series = await su.postSeries.create({ data: seriesData(a1, template) });
    const occurrence = await newPost(a1, {
      seriesId: series.id,
      seriesOccurrence: new Date('2027-01-07T12:00:00Z'),
    });
    await su.postSeries.delete({ where: { id: series.id } });
    const post = await su.post.findUniqueOrThrow({ where: { id: occurrence } });
    expect(post).toMatchObject({ seriesId: null, locationId: a1.locationId });
  });

  it('[LOP-04.6] importação com posts não é apagada', async () => {
    await expect(su.postImport.delete({ where: { id: a1.importId } })).rejects.toThrow(FK);
  });
});

describe('[LOP-NF3] uma ocorrência por série e instante', () => {
  const AT = new Date('2027-01-12T12:00:00Z');

  it('[LOP-NF3] a mesma ocorrência não entra duas vezes', async () => {
    await newPost(a1, { seriesId: a1.seriesId, seriesOccurrence: AT });
    await expect(newPost(a1, { seriesId: a1.seriesId, seriesOccurrence: AT })).rejects.toThrow(UNIQUE);
  });

  it('[LOP-03.5] ocorrência apagada libera o instante só para posts apagados; o modelo fica de fora', async () => {
    const at = new Date('2027-01-14T12:00:00Z');
    const first = await newPost(a1, { seriesId: a1.seriesId, seriesOccurrence: at });
    await su.post.update({ where: { id: first }, data: { deletedAt: new Date() } });
    await newPost(a1, { seriesId: a1.seriesId, seriesOccurrence: at, deletedAt: new Date() });
    await newPost(a1, { seriesId: a1.seriesId, seriesOccurrence: at });
    await newPost(a1, { seriesId: a1.seriesId, seriesOccurrence: at, isSeriesTemplate: true });
  });
});

describe('[LOP-02.1] limites das colunas', () => {
  const update = (data: Record<string, unknown>) =>
    su.postSeries.update({ where: { id: a1.seriesId }, data });

  it('[LOP-02.1] dias de 1 a 7, de 1 a 7 itens, sem repetir', async () => {
    for (const weekdays of [[], [0], [8], [2, 2], [1, 2, 3, 4, 5, 6, 7, 1]]) {
      await expect(update({ weekdays })).rejects.toThrow(CHECK);
    }
    await update({ weekdays: [1, 2, 3, 4, 5, 6, 7] });
    await update({ weekdays: [2, 4] });
  });

  it('[LOP-02.1] minuto do dia de 0 a 1439 e data final não antes do início', async () => {
    await expect(update({ minuteOfDay: 1440 })).rejects.toThrow(CHECK);
    await expect(update({ minuteOfDay: -1 })).rejects.toThrow(CHECK);
    await expect(update({ untilOn: DAY('2027-01-04') })).rejects.toThrow(CHECK);
    await update({ untilOn: DAY('2027-01-05') });
    await update({ untilOn: null });
  });

  it('[LOP-04.5] importação: nome de 1 a 200 e contagens não negativas', async () => {
    const importUpdate = (data: Record<string, unknown>) =>
      su.postImport.update({ where: { id: a1.importId }, data });
    await expect(importUpdate({ fileName: '' })).rejects.toThrow(CHECK);
    await expect(importUpdate({ fileName: 'a'.repeat(201) })).rejects.toThrow(CHECK);
    await expect(importUpdate({ createdCount: -1 })).rejects.toThrow(CHECK);
    await expect(importUpdate({ scheduledCount: -1 })).rejects.toThrow(CHECK);
  });
});

describe('[LOP-NF3] crm_system lê só ids e datas das séries', () => {
  const PERMISSION_DENIED = /permission denied/i;

  it('[LOP-02.2] lê as colunas da varredura de séries, de todas as sub-contas', async () => {
    const rows = await system.$queryRaw<{ location_id: string }[]>`
      SELECT id, location_id::text, materialized_until, until_on, ended_at FROM post_series`;
    expect(rows.map((r) => r.location_id)).toEqual(
      expect.arrayContaining([a1.locationId, a2.locationId, b1.locationId]),
    );
  });

  type Attempt = (db: PrismaClient) => Promise<unknown>;
  const denied: [string, Attempt][] = [
    ['modelo da série', (db) => db.$queryRaw`SELECT template_post_id FROM post_series`],
    ['regra da série', (db) => db.$queryRaw`SELECT weekdays, minute_of_day FROM post_series`],
    ['SELECT * de post_series', (db) => db.$queryRaw`SELECT * FROM post_series`],
    ['importações', (db) => db.$queryRaw`SELECT id FROM post_imports`],
    ['colunas novas de posts', (db) => db.$queryRaw`SELECT series_id, import_id FROM posts`],
    ['escrita', (db) => db.$executeRaw`UPDATE post_series SET ended_at = now()`],
  ];

  it.each(denied)('[LOP-NF3] %s é negado', async (_name, attempt) => {
    await expect(attempt(system)).rejects.toThrow(PERMISSION_DENIED);
  });
});
