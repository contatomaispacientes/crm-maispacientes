/**
 * Schema da spec 11 (data-model.md, "Tabelas da spec 11"): filas e itens isolados por RLS, presos
 * a posts da mesma sub-conta, CHECKs, um post por fila e horário (inclusive apagado) e o que o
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
  queueId: string;
  itemId: string;
  /** Post-modelo do item. */
  templateId: string;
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

let names = 0;
const queueData = (s: Pick<Scope, 'locationId' | 'userId'>, extra: Record<string, unknown> = {}) => ({
  locationId: s.locationId,
  name: `Fila ${(names += 1)}`,
  slots: [9 * 60, 1440 + 18 * 60],
  createdBy: s.userId,
  ...extra,
});
const itemData = (s: Pick<Scope, 'locationId' | 'userId'>, queueId: string, templatePostId: string) => ({
  locationId: s.locationId,
  queueId,
  templatePostId,
  position: 0,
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
  const { id: queueId } = await su.contentQueue.create({ data: queueData(base) });
  const templateId = await newPost(base, { isSeriesTemplate: true });
  const { id: itemId } = await su.contentQueueItem.create({ data: itemData(base, queueId, templateId) });
  await newPost(base, { queueId, queueItemId: itemId, queueSlotAt: new Date('2027-01-04T12:00:00Z') });
  return { agencyId, locationId, userId, queueId, itemId, templateId };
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

describe('[FIL-05.2] RLS de filas e itens', () => {
  const readAll = async () => [
    ...(await app.db.contentQueue.findMany()).map((r) => r.locationId),
    ...(await app.db.contentQueueItem.findMany()).map((r) => r.locationId),
  ];

  it('[FIL-05.2] a sub-conta A1 lê só as filas e itens dela', async () => {
    const seen = await inside(a1, readAll);
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(new Set(seen)).toEqual(new Set([a1.locationId]));
  });

  it('[FIL-05.2] sem contexto, nenhuma linha', async () => {
    expect(await readAll()).toEqual([]);
  });

  it('[FIL-05.2] A1 não cria fila nem item em A2 ou B1', async () => {
    for (const other of [a2, b1]) {
      const template = await newPost(other, { isSeriesTemplate: true });
      await expect(inside(a1, () => app.db.contentQueue.create({ data: queueData(other) }))).rejects.toThrow(
        RLS,
      );
      await expect(
        inside(a1, () => app.db.contentQueueItem.create({ data: itemData(other, other.queueId, template) })),
      ).rejects.toThrow(RLS);
    }
  });

  it('[FIL-05.2] A1 não altera nem apaga fila ou item de outra sub-conta', async () => {
    const counts = await inside(a1, async () => [
      await app.db.contentQueue.updateMany({ where: { id: a2.queueId }, data: { pausedAt: new Date() } }),
      await app.db.contentQueue.deleteMany({ where: { id: b1.queueId } }),
      await app.db.contentQueueItem.updateMany({ where: { id: a2.itemId }, data: { position: 5 } }),
      await app.db.contentQueueItem.deleteMany({ where: { id: b1.itemId } }),
    ]);
    expect(counts.map((r) => r.count)).toEqual([0, 0, 0, 0]);
  });

  it('[FIL-05.2] A1 grava e lê a própria fila e item, com os padrões', async () => {
    const template = await newPost(a1, { isSeriesTemplate: true });
    const created = await inside(a1, async () => {
      const queue = await app.db.contentQueue.create({ data: queueData(a1) });
      await app.db.contentQueueItem.create({ data: itemData(a1, queue.id, template) });
      return queue;
    });
    expect(created).toMatchObject({
      slots: [540, 2520],
      recycle: true,
      minRepeatDays: 30,
      prioritizeNew: true,
      pausedAt: null,
      filledAt: null,
    });
    await su.contentQueue.delete({ where: { id: created.id } });
  });
});

describe('[FIL-05.2] presos à mesma sub-conta', () => {
  it('[FIL-05.2] item, modelo ou post da fila de outra sub-conta é recusado pela FK composta, mesmo sem RLS', async () => {
    const template = await newPost(a1, { isSeriesTemplate: true });
    // Item de A1 numa fila de A2.
    await expect(su.contentQueueItem.create({ data: itemData(a1, a2.queueId, template) })).rejects.toThrow(
      FK,
    );
    // Item de A1 com modelo de B1.
    const foreignTemplate = await newPost(b1, { isSeriesTemplate: true });
    await expect(
      su.contentQueueItem.create({ data: itemData(a1, a1.queueId, foreignTemplate) }),
    ).rejects.toThrow(FK);
    // Post de A1 apontando para fila ou item de outra sub-conta.
    await expect(newPost(a1, { queueId: b1.queueId, queueSlotAt: new Date() })).rejects.toThrow(FK);
    await expect(newPost(a1, { queueItemId: a2.itemId })).rejects.toThrow(FK);
  });

  it('[FIL-01.5] apagar a fila apaga os itens e solta os posts sem apagá-los', async () => {
    const queue = await su.contentQueue.create({ data: queueData(a1) });
    const template = await newPost(a1, { isSeriesTemplate: true });
    const item = await su.contentQueueItem.create({ data: itemData(a1, queue.id, template) });
    const post = await newPost(a1, {
      queueId: queue.id,
      queueItemId: item.id,
      queueSlotAt: new Date('2027-01-05T12:00:00Z'),
    });
    await su.contentQueue.delete({ where: { id: queue.id } });
    expect(await su.contentQueueItem.findUnique({ where: { id: item.id } })).toBeNull();
    const row = await su.post.findUniqueOrThrow({ where: { id: post } });
    expect(row).toMatchObject({ queueId: null, queueItemId: null, locationId: a1.locationId });
    expect(row.queueSlotAt).toEqual(new Date('2027-01-05T12:00:00Z'));
  });

  it('[FIL-02.4] remover o item solta os posts dele e mantém a fila', async () => {
    const template = await newPost(a1, { isSeriesTemplate: true });
    const item = await su.contentQueueItem.create({ data: itemData(a1, a1.queueId, template) });
    const post = await newPost(a1, {
      queueId: a1.queueId,
      queueItemId: item.id,
      queueSlotAt: new Date('2027-01-06T12:00:00Z'),
    });
    await su.contentQueueItem.delete({ where: { id: item.id } });
    expect(await su.post.findUniqueOrThrow({ where: { id: post } })).toMatchObject({
      queueId: a1.queueId,
      queueItemId: null,
    });
  });

  it('[FIL-02.4] apagar de vez o post-modelo remove o item', async () => {
    const template = await newPost(a1, { isSeriesTemplate: true });
    const item = await su.contentQueueItem.create({ data: itemData(a1, a1.queueId, template) });
    await su.post.delete({ where: { id: template } });
    expect(await su.contentQueueItem.findUnique({ where: { id: item.id } })).toBeNull();
  });

  it('[FIL-02.1] um post-modelo serve a um item só', async () => {
    await expect(
      su.contentQueueItem.create({ data: itemData(a1, a1.queueId, a1.templateId) }),
    ).rejects.toThrow(UNIQUE);
  });
});

describe('[FIL-NF2] [FIL-03.8] um post por fila e horário', () => {
  it('[FIL-NF2] o mesmo horário não entra duas vezes', async () => {
    const at = new Date('2027-01-11T12:00:00Z');
    await newPost(a1, { queueId: a1.queueId, queueItemId: a1.itemId, queueSlotAt: at });
    await expect(
      newPost(a1, { queueId: a1.queueId, queueItemId: a1.itemId, queueSlotAt: at }),
    ).rejects.toThrow(UNIQUE);
  });

  it('[FIL-03.8] post apagado continua reservando o horário', async () => {
    const at = new Date('2027-01-12T12:00:00Z');
    const first = await newPost(a1, { queueId: a1.queueId, queueSlotAt: at });
    await su.post.update({ where: { id: first }, data: { deletedAt: new Date() } });
    await expect(newPost(a1, { queueId: a1.queueId, queueSlotAt: at })).rejects.toThrow(UNIQUE);
  });

  it('[FIL-04.3] com queue_slot_at = NULL o horário volta a ficar livre', async () => {
    const at = new Date('2027-01-13T12:00:00Z');
    const first = await newPost(a1, { queueId: a1.queueId, queueSlotAt: at });
    await su.post.update({ where: { id: first }, data: { deletedAt: new Date(), queueSlotAt: null } });
    await newPost(a1, { queueId: a1.queueId, queueSlotAt: at });
    // Outra fila no mesmo instante e posts sem fila não colidem.
    const other = await su.contentQueue.create({ data: queueData(a1) });
    await newPost(a1, { queueId: other.id, queueSlotAt: at });
  });
});

describe('[FIL-01.1] limites das colunas', () => {
  const update = (data: Record<string, unknown>) =>
    su.contentQueue.update({ where: { id: a1.queueId }, data });

  it('[FIL-01.1] horários de 0 a 10079, de 1 a 28 itens, sem repetir', async () => {
    const tooMany = Array.from({ length: 29 }, (_, i) => i * 60);
    for (const slots of [[], [-1], [10080], [60, 60], tooMany]) {
      await expect(update({ slots })).rejects.toThrow(CHECK);
    }
    await update({ slots: tooMany.slice(0, 28) });
    await update({ slots: [0, 10079] });
  });

  it('[FIL-01.1] nome de 1 a 60 e intervalo de 7 a 365 dias', async () => {
    await expect(update({ name: '' })).rejects.toThrow(CHECK);
    await expect(update({ name: 'x'.repeat(61) })).rejects.toThrow(CHECK);
    await expect(update({ minRepeatDays: 6 })).rejects.toThrow(CHECK);
    await expect(update({ minRepeatDays: 366 })).rejects.toThrow(CHECK);
    await update({ minRepeatDays: 365 });
  });

  it('[FIL-01.3] nome único na sub-conta sem diferenciar maiúsculas; outra sub-conta pode repetir', async () => {
    await su.contentQueue.create({ data: queueData(a1, { name: 'Dicas de Saúde' }) });
    await expect(su.contentQueue.create({ data: queueData(a1, { name: 'dicas de saúde' }) })).rejects.toThrow(
      UNIQUE,
    );
    await su.contentQueue.create({ data: queueData(a2, { name: 'dicas de saúde' }) });
  });

  it('[FIL-02.4] posição não negativa', async () => {
    await expect(
      su.contentQueueItem.update({ where: { id: a1.itemId }, data: { position: -1 } }),
    ).rejects.toThrow(CHECK);
  });
});

describe('[FIL-NF2] crm_system lê só o que a varredura precisa', () => {
  const PERMISSION_DENIED = /permission denied/i;

  it('[FIL-03.1] lê ids, pausa e último preenchimento das filas de todas as sub-contas', async () => {
    const rows = await system.$queryRaw<{ location_id: string }[]>`
      SELECT id, location_id::text, paused_at, filled_at FROM content_queues`;
    expect(rows.map((r) => r.location_id)).toEqual(
      expect.arrayContaining([a1.locationId, a2.locationId, b1.locationId]),
    );
  });

  type Attempt = (db: PrismaClient) => Promise<unknown>;
  const denied: [string, Attempt][] = [
    ['nome e horários da fila', (db) => db.$queryRaw`SELECT name, slots FROM content_queues`],
    ['SELECT * de content_queues', (db) => db.$queryRaw`SELECT * FROM content_queues`],
    ['itens', (db) => db.$queryRaw`SELECT id FROM content_queue_items`],
    [
      'colunas novas de posts',
      (db) => db.$queryRaw`SELECT queue_id, queue_item_id, queue_slot_at FROM posts`,
    ],
    ['escrita', (db) => db.$executeRaw`UPDATE content_queues SET filled_at = now()`],
  ];

  it.each(denied)('[FIL-NF2] %s é negado', async (_name, attempt) => {
    await expect(attempt(system)).rejects.toThrow(PERMISSION_DENIED);
  });
});
