/** Filas evergreen (spec 11, tarefa 3): rotas, preenchimento e replanejamento, com Postgres e RLS reais. */
import { randomUUID } from 'node:crypto';
import {
  addDays,
  isoWeekdayOfDate,
  localDate,
  QUEUE_HORIZON_DAYS,
  QUEUE_LEAD_MINUTES,
  type QueueDetail,
  type QueuePlanResponse,
  queueSlots,
  slotOfWeek,
} from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Job, Queue } from 'bullmq';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { QueueFillService } from '../../src/modules/queues/queue-fill.service';
import {
  FILL_LOCATION_QUEUES_JOB,
  FILL_QUEUE_JOB,
  type FillQueueJob,
  QUEUES_QUEUE,
} from '../../src/modules/queues/queue-jobs';
import { QueuesProcessor } from '../../src/modules/queues/queues.processor';
import { LocationsService } from '../../src/modules/tenancy/locations.service';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

const TZ = 'America/Sao_Paulo';
const DAY_MS = 86_400_000;

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let userId: string;
let accountId: string;

type Role = 'MANAGER' | 'EDITOR';

async function as(role: Role = 'MANAGER', locationId = ids.locationA1) {
  await db.locationUser.updateMany({ where: { userId, locationId: ids.locationA1 }, data: { role } });
  const token = new JwtService().sign(
    { sub: userId, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
  const call = (method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string) => {
    const agent = request(app.getHttpServer());
    return agent[method](`/api/v1/locations/${locationId}${path}`).set('Authorization', `Bearer ${token}`);
  };
  return {
    list: () => call('get', '/queues'),
    create: (body: object) => call('post', '/queues').send(body),
    get: (id: string) => call('get', `/queues/${id}`),
    update: (id: string, body: object) => call('patch', `/queues/${id}`).send(body),
    remove: (id: string) => call('delete', `/queues/${id}`),
    pause: (id: string) => call('post', `/queues/${id}/pause`),
    resume: (id: string) => call('post', `/queues/${id}/resume`),
    plan: (id: string) => call('get', `/queues/${id}/plan`),
    addItem: (id: string, body: object) => call('post', `/queues/${id}/items`).send(body),
    getItem: (id: string, itemId: string) => call('get', `/queues/${id}/items/${itemId}`),
    updateItem: (id: string, itemId: string, body: object) =>
      call('put', `/queues/${id}/items/${itemId}`).send(body),
    removeItem: (id: string, itemId: string) => call('delete', `/queues/${id}/items/${itemId}`),
    reorder: (id: string, itemIds: string[]) => call('put', `/queues/${id}/items/order`).send({ itemIds }),
    post: (id: string) => call('get', `/posts/${id}`),
    patchPost: (id: string, body: object) => call('patch', `/posts/${id}`).send(body),
    removePost: (id: string) => call('delete', `/posts/${id}`),
    schedulePost: (id: string, at: Date) =>
      call('post', `/posts/${id}/schedule`).send({ at: at.toISOString() }),
    posts: () => call('get', '/posts?pageSize=100'),
    calendar: (from: string, to: string) => call('get', `/posts/calendar?from=${from}&to=${to}`),
    removeAsset: (id: string) => call('delete', `/assets/${id}`),
  };
}

async function newAccount(locationId = ids.locationA1) {
  const account = await db.socialAccount.create({
    data: {
      locationId,
      platform: 'FACEBOOK',
      authProvider: 'META_FACEBOOK',
      type: 'FACEBOOK_PAGE',
      externalId: randomUUID(),
      name: 'Página',
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return account.id;
}

async function seedDraft(
  caption = 'Dica de saúde',
  opts: { format?: 'TEXT' | 'PHOTO'; locationId?: string } = {},
) {
  const locationId = opts.locationId ?? ids.locationA1;
  const account = locationId === ids.locationA1 ? accountId : await newAccount(locationId);
  const post = await db.post.create({ data: { locationId, caption, createdBy: userId } });
  await db.postTarget.create({
    data: {
      postId: post.id,
      locationId,
      accountId: account,
      platform: 'FACEBOOK',
      format: opts.format ?? 'TEXT',
    },
  });
  return post.id;
}

/** Item direto no banco (modelo oculto com um destino), para montar filas grandes. */
async function rawItem(queueId: string, position: number, caption = `Item ${position}`) {
  const template = await db.post.create({
    data: { locationId: ids.locationA1, caption, createdBy: userId, isSeriesTemplate: true },
  });
  await db.postTarget.create({
    data: {
      postId: template.id,
      locationId: ids.locationA1,
      accountId,
      platform: 'FACEBOOK',
      format: 'TEXT',
    },
  });
  return db.contentQueueItem.create({
    data: {
      locationId: ids.locationA1,
      queueId,
      templatePostId: template.id,
      position,
      createdBy: userId,
      createdAt: new Date(Date.now() - (1000 - position) * 1000),
    },
  });
}

/** `{ weekday, time }` de `days` dias à frente (local). */
function slotIn(days: number, time = '09:00') {
  return { weekday: isoWeekdayOfDate(addDays(localDate(new Date(), TZ), days)), time };
}

async function newQueue(body: Record<string, unknown> = {}): Promise<QueueDetail> {
  const res = await (await as()).create({ name: `Fila ${randomUUID()}`, slots: [slotIn(2)], ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as QueueDetail;
}

async function addItem(queueId: string, caption = 'Dica de saúde') {
  const res = await (
    await as()
  ).addItem(queueId, { fromPostId: await seedDraft(caption), removeSource: true });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string };
}

/** Posts vivos (não apagados) da fila em ordem de horário. */
const livePosts = (queueId: string) =>
  db.post.findMany({
    where: { queueId, deletedAt: null, isSeriesTemplate: false },
    orderBy: { queueSlotAt: 'asc' },
    include: { targets: true },
  });

/** Os horários que o preenchimento cobre agora (seção 3.4). */
function dueSlots(slots: { weekday: number; time: string }[], now = new Date(), tz = TZ) {
  const from = new Date(now.getTime() + QUEUE_LEAD_MINUTES * 60_000);
  const numbers = slots.map((s) => {
    const [h, m] = s.time.split(':').map(Number) as [number, number];
    return slotOfWeek(s.weekday, h * 60 + m);
  });
  return queueSlots(numbers, localDate(from, tz), addDays(localDate(now, tz), QUEUE_HORIZON_DAYS), tz)
    .filter((at) => at.getTime() > from.getTime())
    .map((at) => at.getTime());
}

const fill = (queueId: string, locationId = ids.locationA1) =>
  runInTenant({ agencyId: ids.agencyA, locationId }, () =>
    app.get(QueueFillService).fill(locationId, queueId),
  );

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  await redis.flushdb();
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
});

beforeEach(async () => {
  await redis.flushdb();
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  accountId = await newAccount();
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[FIL-01] criar e configurar', () => {
  it('[FIL-01.1][FIL-01.2][FIL-03.4] fila nova sem itens: padrões, nenhum post e "Sem itens disponíveis"', async () => {
    const queue = await newQueue({ slots: [slotIn(3, '18:30'), slotIn(1, '09:00')] });
    expect(queue).toMatchObject({
      recycle: true,
      minRepeatDays: 30,
      prioritizeNew: true,
      itemCount: 0,
      nextAt: null,
      state: 'NO_ITEMS_AVAILABLE',
      pausedAt: null,
      items: [],
    });
    expect(queue.slots).toHaveLength(2);
    expect(await livePosts(queue.id)).toEqual([]);
    const list = await (await as()).list();
    expect(list.status).toBe(200);
    expect(list.body.items.map((q: { id: string }) => q.id)).toEqual([queue.id]);

    const plan = (await (await as()).plan(queue.id)).body as QueuePlanResponse;
    const slots = plan.weeks.flatMap((w) => w.slots);
    expect(slots.length).toBeGreaterThan(0);
    expect(new Set(slots.map((s) => s.state))).toEqual(new Set(['EMPTY']));
    const audit = await db.auditLog.findFirst({ where: { action: 'queue.created', entityId: queue.id } });
    expect(audit).not.toBeNull();
  });

  it('[FIL-01.3] nome repetido sem diferenciar maiúsculas → QUEUE_NAME_TAKEN; 21ª fila → QUEUE_LIMIT_REACHED', async () => {
    await newQueue({ name: 'Dicas de Saúde' });
    const dup = await (await as()).create({ name: 'dicas de saúde', slots: [slotIn(1)] });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('QUEUE_NAME_TAKEN');
    await db.contentQueue.createMany({
      data: Array.from({ length: 19 }, (_, i) => ({
        locationId: ids.locationA1,
        name: `Fila ${i}`,
        slots: [i],
        createdBy: userId,
      })),
    });
    const over = await (await as()).create({ name: 'Mais uma', slots: [slotIn(1)] });
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('QUEUE_LIMIT_REACHED');
  });

  it('[FIL-01.4] pausar retira os futuros intocados e para; retomar preenche de novo', async () => {
    const queue = await newQueue({ slots: [slotIn(2)] });
    await addItem(queue.id);
    expect((await livePosts(queue.id)).length).toBeGreaterThan(0);

    const paused = await (await as()).pause(queue.id);
    expect(paused.status).toBe(200);
    expect(paused.body).toMatchObject({ state: 'PAUSED', nextAt: null });
    expect(await livePosts(queue.id)).toEqual([]);
    expect(await fill(queue.id)).toEqual({ scheduled: 0, drafts: 0, empty: 0 });

    const resumed = await (await as()).resume(queue.id);
    expect(resumed.status).toBe(200);
    expect(resumed.body.state).toBe('ACTIVE');
    expect((await livePosts(queue.id)).length).toBeGreaterThan(0);
  });

  it('[FIL-01.5] apagar a fila retira os intocados e solta os mexidos como posts comuns', async () => {
    const queue = await newQueue({ slots: [slotIn(2), slotIn(3)], minRepeatDays: 7 });
    const item = await addItem(queue.id);
    const [edited, ...rest] = await livePosts(queue.id);
    expect(rest.length).toBeGreaterThan(0);
    const patch = await (await as()).patchPost(edited!.id, { version: 1, caption: 'Mexido à mão' });
    expect(patch.status, JSON.stringify(patch.body)).toBe(200);

    const res = await (await as()).remove(queue.id);
    expect(res.status).toBe(204);
    expect(await db.contentQueue.findUnique({ where: { id: queue.id } })).toBeNull();
    const kept = await db.post.findUniqueOrThrow({ where: { id: edited!.id } });
    expect(kept).toMatchObject({
      deletedAt: null,
      queueId: null,
      queueItemId: null,
      caption: 'Mexido à mão',
    });
    for (const post of rest) {
      expect((await db.post.findUniqueOrThrow({ where: { id: post.id } })).deletedAt).not.toBeNull();
    }
    const template = await db.post.findFirstOrThrow({
      where: { locationId: ids.locationA1, isSeriesTemplate: true, caption: 'Dica de saúde' },
    });
    expect(template.deletedAt).not.toBeNull();
    expect(item.id).toBeTruthy();
    expect((await (await as()).get(queue.id)).body.error.code).toBe('QUEUE_NOT_FOUND');
  });
});

describe('[FIL-02] itens', () => {
  it('[FIL-02.1][FIL-03.1][FIL-03.6] adicionar do composer apaga o rascunho e preenche as 4 semanas', async () => {
    const slots = [slotIn(1, '09:00'), slotIn(4, '20:15')];
    const queue = await newQueue({ slots });
    const draft = await seedDraft('Apresentação da clínica');
    const res = await (await as()).addItem(queue.id, { fromPostId: draft, removeSource: true });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({
      position: 0,
      captionPreview: 'Apresentação da clínica',
      platforms: ['FACEBOOK'],
      exhausted: false,
    });
    expect((await db.post.findUniqueOrThrow({ where: { id: draft } })).deletedAt).not.toBeNull();

    const posts = await livePosts(queue.id);
    // Com 30 dias de intervalo e um item só, só o primeiro horário recebe o item (FIL-03.3).
    expect(posts).toHaveLength(1);
    const due = dueSlots(slots);
    expect(posts[0]!.queueSlotAt!.getTime()).toBe(due[0]);
    expect(posts[0]).toMatchObject({
      status: 'SCHEDULED',
      caption: 'Apresentação da clínica',
      queueItemId: res.body.id,
      createdBy: userId,
      version: 1,
    });
    expect(posts[0]!.scheduledAt).toEqual(posts[0]!.queueSlotAt);
    // 09:00 local em São Paulo (UTC−3).
    expect(new Date(due[0]!).getUTCHours() === 12 || new Date(due[0]!).getUTCHours() === 23).toBe(true);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'post.created', entityId: posts[0]!.id },
    });
    expect(audit.data).toMatchObject({ queueId: queue.id, queueItemId: res.body.id });
    expect(audit.userId).toBeNull();

    const detail = (await (await as()).get(queue.id)).body as QueueDetail;
    expect(detail).toMatchObject({ itemCount: 1, state: 'ACTIVE' });
    expect(detail.nextAt).toBe(new Date(due[0]!).toISOString());
    expect(detail.items[0]).toMatchObject({ useCount: 1, lastUsedAt: new Date(due[0]!).toISOString() });
  });

  it('[FIL-02.2] reaproveitar um post publicado copia o conteúdo sem mexer nele', async () => {
    const queue = await newQueue();
    const published = await seedDraft('Depoimento');
    await db.postTarget.updateMany({
      where: { postId: published },
      data: { status: 'PUBLISHED', publishedAt: new Date(), runAt: new Date() },
    });
    const before = await db.post.findUniqueOrThrow({ where: { id: published } });
    const res = await (await as()).addItem(queue.id, { fromPostId: published });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const after = await db.post.findUniqueOrThrow({ where: { id: published } });
    expect(after).toEqual(before);
    const item = await db.contentQueueItem.findUniqueOrThrow({
      where: { id: res.body.id },
      include: { template: { include: { targets: true } } },
    });
    expect(item.template).toMatchObject({ caption: 'Depoimento', isSeriesTemplate: true });
    expect(item.template.targets.map((t) => t.status)).toEqual(['DRAFT']);

    const move = await (await as()).addItem(queue.id, { fromPostId: published, removeSource: true });
    expect(move.status).toBe(409);
    expect(move.body.error.code).toBe('QUEUE_SOURCE_NOT_DRAFT');
  });

  it('[FIL-02.3] conteúdo fora das regras ou sem conta conectada → QUEUE_ITEM_INVALID, sem item', async () => {
    const queue = await newQueue();
    const photo = await seedDraft('Sem foto', { format: 'PHOTO' });
    const res = await (await as()).addItem(queue.id, { fromPostId: photo });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('QUEUE_ITEM_INVALID');
    expect(res.body.error.details.targets[0]).toMatchObject({ accountId });
    expect(res.body.error.details.targets[0].issues.length).toBeGreaterThan(0);

    const text = await seedDraft('Conta desconectada');
    await db.socialAccount.update({ where: { id: accountId }, data: { status: 'DISCONNECTED' } });
    const none = await (await as()).addItem(queue.id, { fromPostId: text });
    expect(none.status).toBe(422);
    expect(none.body.error.details).toEqual({ targets: [], reason: 'NO_CONNECTED_ACCOUNT' });
    expect(await db.contentQueueItem.count({ where: { queueId: queue.id } })).toBe(0);
    expect((await db.post.findUniqueOrThrow({ where: { id: text } })).deletedAt).toBeNull();
  });

  it('[FIL-02.4] editar o item replaneja com o conteúdo novo; versão velha → conflito', async () => {
    const queue = await newQueue();
    const item = await addItem(queue.id, 'Versão 1');
    const [old] = await livePosts(queue.id);
    const content = await (await as()).getItem(queue.id, item.id);
    expect(content.status).toBe(200);
    expect(content.body).toMatchObject({ caption: 'Versão 1', version: 1, queueId: queue.id });
    expect(content.body.queue).toEqual({ id: queue.id, name: queue.name });

    const res = await (await as()).updateItem(queue.id, item.id, { version: 1, caption: 'Versão 2' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ caption: 'Versão 2', version: 2 });
    const [fresh] = await livePosts(queue.id);
    expect(fresh!.id).not.toBe(old!.id);
    expect(fresh!.caption).toBe('Versão 2');
    expect(fresh!.queueSlotAt).toEqual(old!.queueSlotAt);
    expect(await db.post.findUniqueOrThrow({ where: { id: old!.id } })).toMatchObject({ queueSlotAt: null });

    const stale = await (await as()).updateItem(queue.id, item.id, { version: 1, caption: 'Velha' });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('POST_VERSION_CONFLICT');
    const invalid = await (
      await as()
    ).updateItem(queue.id, item.id, {
      version: 2,
      targets: [{ accountId, format: 'PHOTO', options: {} }],
    });
    expect(invalid.status).toBe(422);
    expect(invalid.body.error.code).toBe('QUEUE_ITEM_INVALID');
  });

  it('[FIL-02.4] remover e reordenar replanejam; a lista precisa ser exata', async () => {
    const queue = await newQueue({ slots: [slotIn(2)], prioritizeNew: false, minRepeatDays: 7 });
    const a = await addItem(queue.id, 'A');
    const b = await addItem(queue.id, 'B');
    const captions = async () => (await livePosts(queue.id)).map((p) => p.caption);
    expect((await captions()).slice(0, 2)).toEqual(['A', 'B']);

    const bad = await (await as()).reorder(queue.id, [b.id]);
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
    const ok = await (await as()).reorder(queue.id, [b.id, a.id]);
    expect(ok.status).toBe(200);
    expect(ok.body.items.map((i: { id: string }) => i.id)).toEqual([b.id, a.id]);
    expect((await captions()).slice(0, 2)).toEqual(['B', 'A']);

    const removed = await (await as()).removeItem(queue.id, b.id);
    expect(removed.status).toBe(204);
    expect(new Set(await captions())).toEqual(new Set(['A']));
    expect((await (await as()).getItem(queue.id, b.id)).body.error.code).toBe('QUEUE_ITEM_NOT_FOUND');
    expect(
      await db.auditLog.count({
        where: { locationId: ids.locationA1, action: { in: ['queue.reordered', 'queue.item_removed'] } },
      }),
    ).toBe(2);
  });

  it('[FIL-02.5][FIL-03.3] sem reciclar, o item usado fica "Esgotado" e os outros horários vazios', async () => {
    const queue = await newQueue({ slots: [slotIn(2)], recycle: false, minRepeatDays: 7 });
    await addItem(queue.id);
    expect(await livePosts(queue.id)).toHaveLength(1);
    const detail = (await (await as()).get(queue.id)).body as QueueDetail;
    expect(detail.items[0]).toMatchObject({ useCount: 1, exhausted: true });
    const plan = (await (await as()).plan(queue.id)).body as QueuePlanResponse;
    const states = plan.weeks.flatMap((w) => w.slots.map((s) => s.state));
    expect(states.filter((s) => s === 'FILLED')).toHaveLength(1);
    expect(states.filter((s) => s === 'EMPTY').length).toBeGreaterThan(0);
  });

  it('[FIL-02.6] a 201ª → QUEUE_ITEM_LIMIT_REACHED', async () => {
    const queue = await newQueue();
    await db.contentQueue.update({ where: { id: queue.id }, data: { pausedAt: new Date() } });
    for (let i = 0; i < 200; i += 1) await rawItem(queue.id, i);
    const res = await (await as()).addItem(queue.id, { fromPostId: await seedDraft() });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('QUEUE_ITEM_LIMIT_REACHED');
  });

  it('[FIL-02.1] o modelo do item não aparece na lista, no calendário nem no GET do post; os posts da fila trazem a fila', async () => {
    const queue = await newQueue();
    const item = await addItem(queue.id);
    const { templatePostId } = await db.contentQueueItem.findUniqueOrThrow({ where: { id: item.id } });
    const api = await as();
    expect((await api.post(templatePostId)).status).toBe(404);
    const list = await api.posts();
    const listed = list.body.items.map((p: { id: string }) => p.id);
    expect(listed).not.toContain(templatePostId);
    const [post] = await livePosts(queue.id);
    const fromList = list.body.items.find((p: { id: string }) => p.id === post!.id);
    expect(fromList.queueId).toBe(queue.id);
    const detail = await api.post(post!.id);
    expect(detail.body.queue).toEqual({ id: queue.id, name: queue.name });
    const today = localDate(new Date(), TZ);
    const calendar = await api.calendar(today, addDays(today, 30));
    const items = calendar.body.items as { id: string; queueId?: string | null }[];
    expect(items.map((i) => i.id)).not.toContain(templatePostId);
    expect(items.find((i) => i.id === post!.id)!.queueId).toBe(queue.id);
  });

  it('[FIL-02.1] mídia do modelo de um item conta como em uso (ASSET_IN_USE) enquanto o item existe', async () => {
    await db.asset.update({ where: { id: ids.assetA1 }, data: { status: 'READY' } });
    const queue = await newQueue();
    const item = await rawItem(queue.id, 0);
    await db.postMedia.create({
      data: { postId: item.templatePostId, locationId: ids.locationA1, assetId: ids.assetA1, position: 0 },
    });
    const inUse = await (await as()).removeAsset(ids.assetA1);
    expect(inUse.status).toBe(409);
    expect(inUse.body.error.code).toBe('ASSET_IN_USE');
    expect((await (await as()).removeItem(queue.id, item.id)).status).toBe(204);
    expect((await (await as()).removeAsset(ids.assetA1)).status).toBe(204);
  });
});

describe('[FIL-03] preenchimento', () => {
  it('[FIL-03.2] priorizar novos: o mais recente primeiro, depois o rodízio pela ordem', async () => {
    const queue = await newQueue({ slots: [slotIn(2)], minRepeatDays: 7 });
    await db.contentQueue.update({ where: { id: queue.id }, data: { pausedAt: new Date() } });
    await rawItem(queue.id, 0, 'A');
    await rawItem(queue.id, 1, 'B');
    await rawItem(queue.id, 2, 'C');
    await db.contentQueue.update({ where: { id: queue.id }, data: { pausedAt: null } });
    await fill(queue.id);
    // Novos do mais recente (C, B, A); depois o rodízio a partir do anterior (A): B.
    expect((await livePosts(queue.id)).map((p) => p.caption)).toEqual(
      ['C', 'B', 'A', 'B'].slice(0, dueSlots([slotIn(2)]).length),
    );
  });

  it('[FIL-03.2] sem priorizar novos: rodízio pela ordem da fila', async () => {
    const queue = await newQueue({ slots: [slotIn(2)], minRepeatDays: 7, prioritizeNew: false });
    await db.contentQueue.update({ where: { id: queue.id }, data: { pausedAt: new Date() } });
    await rawItem(queue.id, 0, 'A');
    await rawItem(queue.id, 1, 'B');
    await db.contentQueue.update({ where: { id: queue.id }, data: { pausedAt: null } });
    await fill(queue.id);
    expect((await livePosts(queue.id)).map((p) => p.caption)).toEqual(
      ['A', 'B', 'A', 'B', 'A'].slice(0, dueSlots([slotIn(2)]).length),
    );
  });

  it('[FIL-03.5] conta precisando reconectar: os horários viram rascunhos com dia e hora planejados', async () => {
    const queue = await newQueue({ slots: [slotIn(2)], minRepeatDays: 7 });
    await db.socialAccount.update({
      where: { id: accountId },
      data: { status: 'NEEDS_REAUTH', statusReason: 'TOKEN_EXPIRED' },
    });
    await addItem(queue.id);
    const posts = await livePosts(queue.id);
    expect(posts.length).toBe(dueSlots([slotIn(2)]).length);
    for (const post of posts) {
      expect(post).toMatchObject({ status: 'DRAFT', scheduledAt: null });
      expect(post.plannedAt).toEqual(post.queueSlotAt);
    }
  });

  it('[FIL-03.7] com aprovação ligada, o post da fila nasce na primeira etapa, com evento do sistema', async () => {
    await db.location.update({ where: { id: ids.locationA1 }, data: { approvalMode: 'INTERNAL' } });
    const queue = await newQueue();
    await addItem(queue.id);
    const [post] = await livePosts(queue.id);
    expect(post!.approvalStatus).toBe('PENDING_INTERNAL');
    const events = await db.postApprovalEvent.findMany({ where: { postId: post!.id } });
    expect(events).toEqual([expect.objectContaining({ action: 'SUBMIT', userId: null, linkId: null })]);
  });

  it('[FIL-03.8] post da fila apagado fica pulado e não volta', async () => {
    const queue = await newQueue({ slots: [slotIn(2)], minRepeatDays: 7 });
    await addItem(queue.id);
    const [first] = await livePosts(queue.id);
    expect((await (await as()).removePost(first!.id)).status).toBe(409); // agendado: cancelar antes
    await db.postTarget.updateMany({ where: { postId: first!.id }, data: { status: 'CANCELED' } });
    expect((await (await as()).removePost(first!.id)).status).toBe(204);
    await fill(queue.id);
    await (await as()).update(queue.id, { minRepeatDays: 8 });
    expect((await livePosts(queue.id)).map((p) => p.queueSlotAt!.getTime())).not.toContain(
      first!.queueSlotAt!.getTime(),
    );
    const plan = (await (await as()).plan(queue.id)).body as QueuePlanResponse;
    const slot = plan.weeks.flatMap((w) => w.slots).find((s) => s.at === first!.queueSlotAt!.toISOString());
    expect(slot!.state).toBe('SKIPPED');
  });

  it('[FIL-NF2] dois preenchimentos ao mesmo tempo não duplicam horário nem usam item dentro do intervalo', async () => {
    const slots = [1, 2, 3, 4, 5, 6, 7].map((d) => slotIn(d, '10:00'));
    const queue = await newQueue({ slots, minRepeatDays: 7 });
    await db.contentQueue.update({ where: { id: queue.id }, data: { pausedAt: new Date() } });
    for (let i = 0; i < 3; i += 1) await rawItem(queue.id, i);
    await db.contentQueue.update({ where: { id: queue.id }, data: { pausedAt: null } });
    await Promise.all([fill(queue.id), fill(queue.id), fill(queue.id)]);
    const posts = await livePosts(queue.id);
    const at = posts.map((p) => p.queueSlotAt!.getTime());
    expect(new Set(at).size).toBe(at.length);
    const byItem = new Map<string, number[]>();
    for (const p of posts)
      byItem.set(p.queueItemId!, [...(byItem.get(p.queueItemId!) ?? []), p.queueSlotAt!.getTime()]);
    for (const uses of byItem.values()) {
      uses.sort((x, y) => x - y);
      for (let i = 1; i < uses.length; i += 1)
        expect(uses[i]! - uses[i - 1]!).toBeGreaterThanOrEqual(7 * DAY_MS);
    }
    expect(posts.length).toBeGreaterThanOrEqual(12);
  });

  it('[FIL-03.1] o worker (fila queues) preenche no contexto do tenant do job', async () => {
    const queue = await newQueue({ slots: [slotIn(2)], minRepeatDays: 7 });
    await db.contentQueue.update({ where: { id: queue.id }, data: { pausedAt: new Date() } });
    await rawItem(queue.id, 0);
    await db.contentQueue.update({ where: { id: queue.id }, data: { pausedAt: null } });
    const processor = new QueuesProcessor(app.get(QueueFillService));
    const job = {
      name: FILL_QUEUE_JOB,
      data: { agencyId: ids.agencyA, locationId: ids.locationA2, queueId: queue.id },
    } as Job<FillQueueJob>;
    // Job de outra sub-conta não enxerga a fila (RLS).
    expect(await processor.process(job)).toEqual({ scheduled: 0, drafts: 0, empty: 0 });
    const result = await processor.process({
      ...job,
      data: { ...job.data, locationId: ids.locationA1 },
    } as Job<FillQueueJob>);
    expect(result.scheduled).toBe(dueSlots([slotIn(2)]).length);
    expect((await db.contentQueue.findUniqueOrThrow({ where: { id: queue.id } })).filledAt).not.toBeNull();
  });
});

describe('[FIL-04] replanejamento', () => {
  it('[FIL-04.3][FIL-04.4] preserva editado, aprovado por pessoa, arrastado, cancelado sozinho e enviado', async () => {
    const slots = [1, 2, 3, 4, 5, 6].map((d) => slotIn(d, '11:00'));
    const queue = await newQueue({ slots, minRepeatDays: 7 });
    await db.contentQueue.update({ where: { id: queue.id }, data: { pausedAt: new Date() } });
    for (let i = 0; i < 6; i += 1) await rawItem(queue.id, i);
    await db.contentQueue.update({ where: { id: queue.id }, data: { pausedAt: null } });
    await fill(queue.id);
    const [edited, approved, moved, canceled, sent, untouched] = await livePosts(queue.id);

    await db.post.update({ where: { id: edited!.id }, data: { version: 2 } });
    await db.postApprovalEvent.create({
      data: {
        postId: approved!.id,
        locationId: ids.locationA1,
        action: 'APPROVE',
        fromStatus: 'PENDING_INTERNAL',
        toStatus: 'APPROVED',
        postVersion: 1,
        userId,
      },
    });
    const movedAt = new Date(moved!.queueSlotAt!.getTime() + 3_600_000);
    await db.postTarget.updateMany({ where: { postId: moved!.id }, data: { runAt: movedAt } });
    await db.postTarget.updateMany({ where: { postId: canceled!.id }, data: { status: 'CANCELED' } });
    await db.postTarget.updateMany({ where: { postId: sent!.id }, data: { status: 'PUBLISHING' } });

    const res = await (await as()).update(queue.id, { prioritizeNew: false });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    for (const kept of [edited, approved, moved, canceled, sent]) {
      const row = await db.post.findUniqueOrThrow({ where: { id: kept!.id } });
      expect(row, kept!.caption).toMatchObject({ deletedAt: null, queueSlotAt: kept!.queueSlotAt });
    }
    const gone = await db.post.findUniqueOrThrow({
      where: { id: untouched!.id },
      include: { targets: true },
    });
    expect(gone.deletedAt).not.toBeNull();
    expect(gone.queueSlotAt).toBeNull();
    expect(gone.targets.map((t) => t.status)).toEqual(['CANCELED']);
    // O horário dele foi preenchido de novo.
    const refilled = await db.post.findFirst({
      where: { queueId: queue.id, queueSlotAt: untouched!.queueSlotAt, deletedAt: null },
    });
    expect(refilled).not.toBeNull();
    // Renomear não replaneja.
    const before = (await livePosts(queue.id)).map((p) => p.id);
    await (await as()).update(queue.id, { name: 'Outro nome' });
    expect((await livePosts(queue.id)).map((p) => p.id)).toEqual(before);
  });
});

describe('[FIL-05] acesso, isolamento e limites', () => {
  it('[FIL-05.1] EDITOR vê, mas não muda: 403 FORBIDDEN', async () => {
    const queue = await newQueue();
    const editor = await as('EDITOR');
    expect((await editor.get(queue.id)).status).toBe(200);
    expect((await editor.plan(queue.id)).status).toBe(200);
    expect((await editor.list()).status).toBe(200);
    for (const res of [
      await editor.create({ name: 'Nova', slots: [slotIn(1)] }),
      await editor.update(queue.id, { name: 'X' }),
      await editor.pause(queue.id),
      await editor.remove(queue.id),
      await editor.addItem(queue.id, { fromPostId: await seedDraft() }),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
  });

  it('[FIL-05.2] fila, item ou post de outra sub-conta pela URL da A1 → 404', async () => {
    const queue = await newQueue();
    const item = await addItem(queue.id);
    await db.locationUser.create({
      data: { locationId: ids.locationA2, userId, agencyId: ids.agencyA, role: 'MANAGER' },
    });
    const a2 = await as('MANAGER', ids.locationA2);
    for (const res of [
      await a2.get(queue.id),
      await a2.plan(queue.id),
      await a2.pause(queue.id),
      await a2.remove(queue.id),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('QUEUE_NOT_FOUND');
    }
    const other = await newQueue();
    const wrong = await (await as()).getItem(other.id, item.id);
    expect(wrong.status).toBe(404);
    expect(wrong.body.error.code).toBe('QUEUE_ITEM_NOT_FOUND');
    const foreignPost = await seedDraft('De fora', { locationId: ids.locationA2 });
    const res = await (await as()).addItem(queue.id, { fromPostId: foreignPost, removeSource: true });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('POST_NOT_FOUND');
    expect((await db.post.findUniqueOrThrow({ where: { id: foreignPost } })).deletedAt).toBeNull();
    expect(await db.contentQueue.count({ where: { id: queue.id } })).toBe(1);
  });

  it('[FIL-05.3] leitura: o 121º pedido no minuto → 429 RATE_LIMITED com Retry-After', async () => {
    const api = await as();
    for (let i = 0; i < 120; i += 1) expect((await api.list()).status).toBe(200);
    const res = await api.list();
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('[FIL-NF] desempenho', () => {
  it('[FIL-NF1][FIL-NF3] 28 horários por semana: preencher e replanejar em ≤ 10 s; plano com 200 itens em p95 ≤ 300 ms', async () => {
    const slots = [1, 2, 3, 4, 5, 6, 7].flatMap((weekday) =>
      ['08:00', '11:00', '14:00', '17:00'].map((time) => ({ weekday, time })),
    );
    const queue = await newQueue({ slots, minRepeatDays: 7 });
    await db.contentQueue.update({ where: { id: queue.id }, data: { pausedAt: new Date() } });
    for (let i = 0; i < 28; i += 1) await rawItem(queue.id, i);
    await db.contentQueue.update({ where: { id: queue.id }, data: { pausedAt: null } });

    let started = Date.now();
    const result = await fill(queue.id);
    const fillMs = Date.now() - started;
    expect(result.scheduled).toBe(dueSlots(slots).length);
    expect(result.scheduled).toBeGreaterThanOrEqual(108);
    expect(fillMs).toBeLessThanOrEqual(10_000);

    started = Date.now();
    const res = await (await as()).update(queue.id, { prioritizeNew: false });
    const replanMs = Date.now() - started;
    expect(res.status).toBe(200);
    expect((await livePosts(queue.id)).length).toBe(result.scheduled);
    expect(replanMs).toBeLessThanOrEqual(10_000);

    await db.contentQueue.update({ where: { id: queue.id }, data: { pausedAt: new Date() } });
    for (let i = 28; i < 200; i += 1) await rawItem(queue.id, i);
    await db.contentQueue.update({ where: { id: queue.id }, data: { pausedAt: null } });
    const api = await as();
    const times: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const t = Date.now();
      const plan = await api.plan(queue.id);
      times.push(Date.now() - t);
      expect(plan.status).toBe(200);
    }
    times.sort((a, b) => a - b);
    expect(times[Math.ceil(times.length * 0.95) - 1]).toBeLessThanOrEqual(300);
    console.info(`[FIL-NF] fill ${fillMs} ms, replan ${replanMs} ms, plan p95 ${times[18]} ms`);
  }, 60_000);
});

describe('[FIL] revisão de código do servidor', () => {
  const setTimezone = (timezone: string) =>
    runInTenant({ agencyId: ids.agencyA, locationId: ids.locationA1, userId }, () =>
      app.get(LocationsService).update(ids.locationA1, { timezone }),
    );

  it('[FIL-03.6] mudar o fuso da sub-conta não duplica: o preenchimento tira os intocados fora do horário local', async () => {
    const slots = [slotIn(2, '09:00')];
    const queue = await newQueue({ slots, minRepeatDays: 7 });
    await addItem(queue.id);
    const before = await livePosts(queue.id);
    expect(before.map((p) => p.queueSlotAt!.getTime())).toEqual(dueSlots(slots));

    await setTimezone('America/Manaus');
    await fill(queue.id);
    const after = await livePosts(queue.id);
    expect(after.map((p) => p.queueSlotAt!.getTime())).toEqual(dueSlots(slots, new Date(), 'America/Manaus'));
    for (const old of before) {
      expect((await db.post.findUniqueOrThrow({ where: { id: old.id } })).deletedAt).not.toBeNull();
    }
  });

  it('[FIL-03.6] mudar o fuso enfileira o preenchimento das filas da sub-conta, que o worker faz', async () => {
    const slots = [slotIn(2, '09:00')];
    const queue = await newQueue({ slots, minRepeatDays: 7 });
    await addItem(queue.id);
    await setTimezone('America/Manaus');
    const jobs = await app
      .get<Queue<FillQueueJob>>(getQueueToken(QUEUES_QUEUE))
      .getJobs(['waiting', 'delayed', 'prioritized']);
    const job = jobs.find((j) => j.name === FILL_LOCATION_QUEUES_JOB && j.data.locationId === ids.locationA1);
    expect(job?.data).toEqual({ agencyId: ids.agencyA, locationId: ids.locationA1 });
    await new QueuesProcessor(app.get(QueueFillService)).process(job as Job<FillQueueJob>);
    const after = await livePosts(queue.id);
    expect(after.map((p) => p.queueSlotAt!.getTime())).toEqual(dueSlots(slots, new Date(), 'America/Manaus'));
  });

  it('[FIL-04.3] rascunho da fila agendado por uma pessoa no horário planejado fica no replanejamento', async () => {
    const queue = await newQueue({ slots: [slotIn(2, '10:00')], minRepeatDays: 7 });
    await addItem(queue.id);
    const posts = await livePosts(queue.id);
    // Criados e agendados pela fila dentro da requisição: sem `updated_by`.
    expect(posts.map((p) => p.updatedBy)).toEqual(posts.map(() => null));
    const [first] = posts;
    // Como um horário que virou rascunho (FIL-03.5), agendado depois por uma pessoa no mesmo horário.
    await db.postTarget.updateMany({ where: { postId: first!.id }, data: { status: 'DRAFT', runAt: null } });
    const res = await (await as()).schedulePost(first!.id, first!.queueSlotAt!);
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    expect((await (await as()).update(queue.id, { prioritizeNew: false })).status).toBe(200);
    const kept = await db.post.findUniqueOrThrow({ where: { id: first!.id } });
    expect(kept).toMatchObject({ deletedAt: null, queueSlotAt: first!.queueSlotAt, updatedBy: userId });
    // Os refeitos pelo replanejamento (depois do PATCH da pessoa) também nascem sem `updated_by`.
    const others = (await livePosts(queue.id)).filter((p) => p.id !== first!.id);
    expect(others.length).toBeGreaterThan(0);
    expect(others.map((p) => p.updatedBy)).toEqual(others.map(() => null));
  });

  it('[FIL-03.3][FIL-02.5] post da fila publicado e depois apagado segue como uso; o pulado que nunca saiu não', async () => {
    const queue = await newQueue({ slots: [slotIn(2, '10:00')], recycle: false, minRepeatDays: 7 });
    await addItem(queue.id);
    const [used, ...rest] = await livePosts(queue.id);
    expect(rest).toEqual([]);
    await db.postTarget.updateMany({
      where: { postId: used!.id },
      data: { status: 'PUBLISHED', publishedAt: new Date(), runAt: used!.queueSlotAt },
    });
    await db.post.update({ where: { id: used!.id }, data: { deletedAt: new Date() } });
    expect((await (await as()).update(queue.id, { prioritizeNew: false })).status).toBe(200);
    expect(await livePosts(queue.id)).toEqual([]);
    const detail = (await (await as()).get(queue.id)).body as QueueDetail;
    expect(detail.items[0]).toMatchObject({ useCount: 1, exhausted: true });

    const other = await newQueue({ slots: [slotIn(2, '11:00')], recycle: false, minRepeatDays: 7 });
    await addItem(other.id);
    const [skipped] = await livePosts(other.id);
    await db.postTarget.updateMany({ where: { postId: skipped!.id }, data: { status: 'CANCELED' } });
    await db.post.update({ where: { id: skipped!.id }, data: { deletedAt: new Date() } });
    await fill(other.id);
    const again = await livePosts(other.id);
    expect(again).toHaveLength(1);
    expect(again[0]!.queueSlotAt).not.toEqual(skipped!.queueSlotAt);
  });

  it('[FIL-03.3] o intervalo mínimo conta do instante real do uso (post movido), não do horário', async () => {
    const queue = await newQueue({ slots: [slotIn(2, '10:00')], minRepeatDays: 7 });
    await addItem(queue.id);
    const [first, second] = await livePosts(queue.id);
    expect(second).toBeDefined();
    await db.postTarget.updateMany({
      where: { postId: first!.id },
      data: { runAt: new Date(first!.queueSlotAt!.getTime() + DAY_MS) },
    });
    expect((await (await as()).update(queue.id, { prioritizeNew: false })).status).toBe(200);
    const live = (await livePosts(queue.id)).map((p) => p.queueSlotAt!.getTime());
    expect(live).toContain(first!.queueSlotAt!.getTime());
    // A 6 dias do uso real (o post movido): fica vazio.
    expect(live).not.toContain(second!.queueSlotAt!.getTime());
  });

  it('[FIL-03.1] falha do preenchimento depois de uma mudança enfileira nova tentativa da fila', async () => {
    const queue = await newQueue();
    const service = app.get(QueueFillService);
    const spy = vi.spyOn(service, 'fill').mockRejectedValueOnce(new Error('banco fora'));
    try {
      await runInTenant({ agencyId: ids.agencyA, locationId: ids.locationA1 }, () =>
        service.fillQuietly(ids.locationA1, queue.id),
      );
    } finally {
      spy.mockRestore();
    }
    const jobs = await app
      .get<Queue<FillQueueJob>>(getQueueToken(QUEUES_QUEUE))
      .getJobs(['waiting', 'delayed', 'prioritized']);
    const retry = jobs.find((j) => j.data.queueId === queue.id);
    expect(retry?.name).toBe(FILL_QUEUE_JOB);
    expect(retry?.id).toMatch(new RegExp(`^queue-${queue.id}-retry-\\d+$`));
    expect(retry?.data).toEqual({ agencyId: ids.agencyA, locationId: ids.locationA1, queueId: queue.id });
    expect(retry?.opts.attempts).toBeGreaterThan(1);
    expect(retry?.opts.backoff).toBeDefined();
  });
});
