/** Categorias, tags e origem (spec 12, tarefa 3): rotas, marcação, séries, filas, CSV e filtros, com Postgres e RLS reais. */
import { randomUUID } from 'node:crypto';
import {
  addDays,
  fromZonedParts,
  isoWeekdayOf,
  isoWeekdayOfDate,
  localDate,
  type PostDetail,
  type PostSummary,
} from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { AuditService } from '../../src/modules/audit/audit.service';
import { QueueFillService } from '../../src/modules/queues/queue-fill.service';
import { SeriesService } from '../../src/modules/posts/series.service';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

const TZ = 'America/Sao_Paulo';

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let userId: string;
let accountId: string;

type Role = 'MANAGER' | 'EDITOR' | 'VIEWER';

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
    categories: () => call('get', '/categories'),
    createCategory: (body: object) => call('post', '/categories').send(body),
    updateCategory: (id: string, body: object) => call('patch', `/categories/${id}`).send(body),
    deleteCategory: (id: string) => call('delete', `/categories/${id}`),
    tags: () => call('get', '/tags'),
    createTag: (body: object) => call('post', '/tags').send(body),
    resolveTags: (names: string[]) => call('post', '/tags/resolve').send({ names }),
    renameTag: (id: string, body: object) => call('patch', `/tags/${id}`).send(body),
    deleteTag: (id: string) => call('delete', `/tags/${id}`),
    updateQueue: (id: string, body: object) => call('patch', `/queues/${id}`).send(body),
    labels: (postId: string, body: object) => call('put', `/posts/${postId}/labels`).send(body),
    createPost: (body: object) => call('post', '/posts').send(body),
    post: (id: string) => call('get', `/posts/${id}`),
    list: (query = '') => call('get', `/posts${query}`),
    ids: (query = '') => call('get', `/posts/ids${query}`),
    calendar: (query: string) => call('get', `/posts/calendar?${query}`),
    bulk: (body: object) => call('post', '/posts/bulk').send(body),
    schedule: (id: string, body: object) => call('post', `/posts/${id}/schedule`).send(body),
    createQueue: (body: object) => call('post', '/queues').send(body),
    addItem: (queueId: string, body: object) => call('post', `/queues/${queueId}/items`).send(body),
    getItem: (queueId: string, itemId: string) => call('get', `/queues/${queueId}/items/${itemId}`),
    itemLabels: (queueId: string, itemId: string, body: object) =>
      call('put', `/queues/${queueId}/items/${itemId}/labels`).send(body),
    importPreview: (rows: object[]) => call('post', '/imports/preview').send({ rows }),
    importCommit: (rows: object[]) =>
      call('post', '/imports').send({ fileName: 'pauta.csv', mode: 'DRAFTS', rows }),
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
      name: `Página ${randomUUID().slice(0, 6)}`,
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return account.id;
}

async function seedDraft(locationId = ids.locationA1, data: { plannedAt?: Date } = {}) {
  const account = locationId === ids.locationA1 ? accountId : await newAccount(locationId);
  const post = await db.post.create({
    data: { locationId, caption: 'Dica de saúde', createdBy: userId, plannedAt: data.plannedAt ?? null },
  });
  await db.postTarget.create({
    data: { postId: post.id, locationId, accountId: account, platform: 'FACEBOOK', format: 'TEXT' },
  });
  return post.id;
}

const seedCategory = (name: string, locationId = ids.locationA1, archived = false) =>
  db.postCategory.create({
    data: {
      locationId,
      name,
      nameKey: name.toLowerCase(),
      color: 'BLUE',
      createdBy: userId,
      archivedAt: archived ? new Date() : null,
    },
  });

const seedTag = (name: string, locationId = ids.locationA1) =>
  db.postTag.create({ data: { locationId, name, nameKey: name.toLowerCase() } });

/** Marca um destino como publicado (o gatilho deriva o status do post). */
const publish = (postId: string) =>
  db.postTarget.updateMany({
    where: { postId },
    data: { status: 'PUBLISHED', publishedAt: new Date(), runAt: new Date(), externalId: randomUUID() },
  });

/** 09:00 local de daqui a `days` dias. */
function localNine(days: number): Date {
  const [year, month, day] = addDays(localDate(new Date(), TZ), days).split('-').map(Number) as [
    number,
    number,
    number,
  ];
  return fromZonedParts({ year, month, day, hour: 9, minute: 0 }, TZ);
}

const labelsOfPost = (postId: string) =>
  db.post.findUniqueOrThrow({
    where: { id: postId },
    select: { categoryId: true, tagLinks: { select: { tagId: true }, orderBy: { tagId: 'asc' } } },
  });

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

describe('categorias (CAT-01)', () => {
  it('[CAT-01.1][CAT-06.1] EDITOR cria; nome único sem maiúsculas nem acentos; lista com o número de posts', async () => {
    const editor = await as('EDITOR');
    const created = await editor.createCategory({ name: 'Dica de Saúde', color: 'GREEN' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({
      name: 'Dica de Saúde',
      color: 'GREEN',
      archived: false,
      postCount: 0,
    });

    const repeated = await editor.createCategory({ name: '  dica de  SAUDE ', color: 'RED' });
    expect(repeated.status).toBe(409);
    expect(repeated.body.error.code).toBe('CATEGORY_NAME_TAKEN');

    const postId = await seedDraft();
    await db.post.update({ where: { id: postId }, data: { categoryId: created.body.id } });
    // Apagado e modelo oculto não contam.
    const gone = await seedDraft();
    await db.post.update({
      where: { id: gone },
      data: { categoryId: created.body.id, deletedAt: new Date() },
    });
    await seedCategory('Institucional');

    const list = await (await as('VIEWER')).categories();
    expect(list.status).toBe(200);
    expect(list.body.items.map((c: { name: string; postCount: number }) => [c.name, c.postCount])).toEqual([
      ['Dica de Saúde', 1],
      ['Institucional', 0],
    ]);
    const audit = await db.auditLog.findFirst({
      where: { action: 'category.created', entityId: created.body.id },
    });
    expect(audit).not.toBeNull();
  });

  it('[CAT-01.2][CAT-06.1] renomear e trocar a cor com POSTS_EDIT; arquivar só com POSTS_PUBLISH', async () => {
    const category = await seedCategory('Depoimento');
    const editor = await as('EDITOR');
    const renamed = await editor.updateCategory(category.id, { name: 'Depoimentos', color: 'PURPLE' });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ name: 'Depoimentos', color: 'PURPLE' });

    const denied = await editor.updateCategory(category.id, { archived: true });
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('FORBIDDEN');

    const manager = await as('MANAGER');
    const archived = await manager.updateCategory(category.id, { archived: true });
    expect(archived.body.archived).toBe(true);
    expect(
      (await db.postCategory.findUniqueOrThrow({ where: { id: category.id } })).archivedAt,
    ).not.toBeNull();
    const back = await manager.updateCategory(category.id, { archived: false });
    expect(back.body.archived).toBe(false);
    const actions = (
      await db.auditLog.findMany({ where: { entityId: category.id }, orderBy: { createdAt: 'asc' } })
    ).map((a) => a.action);
    expect(actions).toEqual(['category.updated', 'category.archived', 'category.unarchived']);

    await seedCategory('Institucional');
    const taken = await manager.updateCategory(category.id, { name: 'INSTITUCIONAL' });
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe('CATEGORY_NAME_TAKEN');
  });

  it('[CAT-01.2] arquivada não marca post novo (422), mas fica no post que já a tem', async () => {
    const category = await seedCategory('Campanha', ids.locationA1, true);
    const postId = await seedDraft();
    const api = await as();
    const refused = await api.labels(postId, { categoryId: category.id, tagIds: [] });
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('CATEGORY_ARCHIVED');

    await db.post.update({ where: { id: postId }, data: { categoryId: category.id } });
    const tag = await seedTag('cardiologia');
    const kept = await api.labels(postId, { categoryId: category.id, tagIds: [tag.id] });
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    expect(kept.body).toEqual({
      category: { id: category.id, name: 'Campanha', color: 'BLUE' },
      tags: [{ id: tag.id, name: 'cardiologia' }],
    });
  });

  it('[CAT-01.3] apagar tira a categoria dos posts e informa quantos eram', async () => {
    const category = await seedCategory('Institucional');
    const posts = [await seedDraft(), await seedDraft()];
    await db.post.updateMany({ where: { id: { in: posts } }, data: { categoryId: category.id } });
    const editor = await as('EDITOR');
    expect((await editor.deleteCategory(category.id)).status).toBe(403);

    const res = await (await as('MANAGER')).deleteCategory(category.id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ postsCleared: 2 });
    expect(await db.post.count({ where: { id: { in: posts }, categoryId: null } })).toBe(2);
    expect(await db.postCategory.count({ where: { id: category.id } })).toBe(0);
    const again = await (await as('MANAGER')).deleteCategory(category.id);
    expect(again.status).toBe(404);
    expect(again.body.error.code).toBe('CATEGORY_NOT_FOUND');
  });

  it('[CAT-01.4] a 51ª categoria (arquivadas incluídas) → 409 CATEGORY_LIMIT_REACHED', async () => {
    await db.postCategory.createMany({
      data: Array.from({ length: 50 }, (_, i) => ({
        locationId: ids.locationA1,
        name: `Categoria ${i}`,
        nameKey: `categoria ${i}`,
        color: 'SLATE' as const,
        createdBy: userId,
        archivedAt: i % 2 === 0 ? new Date() : null,
      })),
    });
    const res = await (await as()).createCategory({ name: 'Mais uma', color: 'RED' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CATEGORY_LIMIT_REACHED');
    // Em outra sub-conta, o teto é dela.
    await db.locationUser.create({
      data: { locationId: ids.locationA2, userId, agencyId: ids.agencyA, role: 'MANAGER' },
    });
    expect(
      (await (await as('MANAGER', ids.locationA2)).createCategory({ name: 'Mais uma', color: 'RED' })).status,
    ).toBe(201);
  });
});

describe('tags (CAT-02)', () => {
  it('[CAT-02.1] criar tira o "#"; um nome existente reaproveita a tag; resolve cria as que faltam, na ordem', async () => {
    const editor = await as('EDITOR');
    const first = await editor.createTag({ name: '#Cardiologia' });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ name: 'Cardiologia', postCount: 0 });
    const again = await editor.createTag({ name: 'CARDIOLOGIA' });
    expect(again.body.id).toBe(first.body.id);
    expect(await db.postTag.count({ where: { locationId: ids.locationA1 } })).toBe(1);

    const resolved = await editor.resolveTags(['campanha-novembro', 'cardiologia', '#Campanha-Novembro']);
    expect(resolved.status).toBe(200);
    expect(resolved.body.tags.map((t: { name: string }) => t.name)).toEqual([
      'campanha-novembro',
      'Cardiologia',
    ]);
    expect(resolved.body.tags[1].id).toBe(first.body.id);
    expect(await db.auditLog.count({ where: { action: 'tag.created', locationId: ids.locationA1 } })).toBe(2);

    const list = await (await as('VIEWER')).tags();
    expect(list.body.items.map((t: { name: string }) => t.name)).toEqual([
      'campanha-novembro',
      'Cardiologia',
    ]);
  });

  it('[CAT-02.2][CAT-02.3] renomear (nome repetido → TAG_NAME_TAKEN) e apagar tira a tag dos posts', async () => {
    const [a, b] = [await seedTag('saude'), await seedTag('cardio')];
    const postId = await seedDraft();
    await db.postTagLink.create({ data: { postId, tagId: a.id, locationId: ids.locationA1 } });
    const editor = await as('EDITOR');
    const taken = await editor.renameTag(b.id, { name: 'Saúde' });
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe('TAG_NAME_TAKEN');
    const renamed = await editor.renameTag(a.id, { name: 'Saúde' });
    expect(renamed.body).toEqual({ id: a.id, name: 'Saúde', postCount: 1 });

    expect((await editor.deleteTag(a.id)).status).toBe(403);
    const removed = await (await as('MANAGER')).deleteTag(a.id);
    expect(removed.body).toEqual({ postsCleared: 1 });
    expect(await db.postTagLink.count({ where: { postId } })).toBe(0);
  });

  it('[CAT-02.3] a 501ª tag → 409 TAG_LIMIT_REACHED; mais de 10 tags num post → 400 VALIDATION_ERROR', async () => {
    await db.postTag.createMany({
      data: Array.from({ length: 500 }, (_, i) => ({
        locationId: ids.locationA1,
        name: `tag${i}`,
        nameKey: `tag${i}`,
      })),
    });
    const api = await as();
    const res = await api.createTag({ name: 'nova' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TAG_LIMIT_REACHED');
    // Uma existente ainda é reaproveitada.
    expect((await api.resolveTags(['tag1'])).status).toBe(200);

    const tags = await db.postTag.findMany({ where: { locationId: ids.locationA1 }, take: 11 });
    const tooMany = await api.labels(await seedDraft(), { categoryId: null, tagIds: tags.map((t) => t.id) });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('marcar posts (CAT-03)', () => {
  it('[CAT-03.1] o post novo nasce com categoria e tags; o detalhe e a lista trazem labels e origem', async () => {
    const category = await seedCategory('Dica');
    const tags = [await seedTag('b-tag'), await seedTag('a-tag')];
    const api = await as('EDITOR');
    const res = await api.createPost({
      caption: 'Beba água',
      targets: [{ accountId, format: 'TEXT' }],
      categoryId: category.id,
      tagIds: tags.map((t) => t.id),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const detail = res.body as PostDetail;
    expect(detail.labels).toEqual({
      category: { id: category.id, name: 'Dica', color: 'BLUE' },
      tags: [
        { id: tags[1]!.id, name: 'a-tag' },
        { id: tags[0]!.id, name: 'b-tag' },
      ],
    });
    expect(detail.origin).toBe('COMPOSER');
    const list = await api.list();
    const item = (list.body.items as PostSummary[]).find((p) => p.id === detail.id)!;
    expect(item.labels).toEqual(detail.labels);
    expect(item.origin).toBe('COMPOSER');

    const archived = await seedCategory('Velha', ids.locationA1, true);
    const refused = await api.createPost({
      caption: 'x',
      targets: [{ accountId, format: 'TEXT' }],
      categoryId: archived.id,
    });
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('CATEGORY_ARCHIVED');
  });

  it('[CAT-03.1][CAT-03.2] EDITOR marca um post publicado sem mudar versão, updated_at, updated_by nem aprovação', async () => {
    const postId = await seedDraft();
    await publish(postId);
    await db.post.update({ where: { id: postId }, data: { approvalStatus: 'APPROVED', approvedVersion: 1 } });
    const before = await db.post.findUniqueOrThrow({ where: { id: postId } });
    const category = await seedCategory('Institucional');
    const tag = await seedTag('marca');

    const res = await (await as('EDITOR')).labels(postId, { categoryId: category.id, tagIds: [tag.id] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.category.id).toBe(category.id);
    const after = await db.post.findUniqueOrThrow({ where: { id: postId } });
    expect(after).toMatchObject({
      version: before.version,
      updatedBy: before.updatedBy,
      approvalStatus: 'APPROVED',
      approvedVersion: 1,
      status: 'PUBLISHED',
      categoryId: category.id,
    });
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'post.labels_changed', entityId: postId },
    });
    expect(audit.data).toMatchObject({ category: { from: null, to: category.id }, tagsAdded: [tag.id] });

    // Tirar tudo.
    const cleared = await (await as('EDITOR')).labels(postId, { categoryId: null, tagIds: [] });
    expect(cleared.body).toEqual({ category: null, tags: [] });
  });

  it('[CAT-03.1] post apagado e modelo oculto → 404 POST_NOT_FOUND; VIEWER → 403', async () => {
    const api = await as();
    const deleted = await seedDraft();
    await db.post.update({ where: { id: deleted }, data: { deletedAt: new Date() } });
    const template = await seedDraft();
    await db.post.update({ where: { id: template }, data: { isSeriesTemplate: true } });
    for (const postId of [deleted, template, randomUUID()]) {
      const res = await api.labels(postId, { categoryId: null, tagIds: [] });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('POST_NOT_FOUND');
    }
    const viewer = await (await as('VIEWER')).labels(await seedDraft(), { categoryId: null, tagIds: [] });
    expect(viewer.status).toBe(403);
  });

  it('[CAT-03.3] ocorrências da série nascem com a categoria e as tags do post; "esta e as próximas" leva a marcação', async () => {
    const category = await seedCategory('Recorrente');
    const tag = await seedTag('semanal');
    const postId = await seedDraft();
    await db.post.update({ where: { id: postId }, data: { categoryId: category.id } });
    await db.postTagLink.create({ data: { postId, tagId: tag.id, locationId: ids.locationA1 } });
    const at = localNine(1);
    const api = await as();
    const res = await api.schedule(postId, {
      at: at.toISOString(),
      repeat: { weekdays: [isoWeekdayOf(at, TZ)], until: null },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const seriesId = (await db.post.findUniqueOrThrow({ where: { id: postId } })).seriesId!;
    await runInTenant({ agencyId: ids.agencyA, locationId: ids.locationA1 }, () =>
      app.get(SeriesService).materialize(ids.locationA1, seriesId),
    );
    const occurrences = await db.post.findMany({
      where: { seriesId, deletedAt: null, NOT: { id: postId } },
      include: { tagLinks: true },
    });
    expect(occurrences.length).toBeGreaterThan(1);
    for (const occurrence of occurrences) {
      expect(occurrence.categoryId).toBe(category.id);
      expect(occurrence.tagLinks.map((l) => l.tagId)).toEqual([tag.id]);
    }
    const shown = await api.post(occurrences.find((o) => !o.isSeriesTemplate)!.id);
    expect(shown.body.origin).toBe('RECURRING');

    // "Esta e as próximas" a partir da primeira, com outra marcação.
    const other = await seedCategory('Outra');
    await api.labels(postId, { categoryId: other.id, tagIds: [] });
    const update = await request(app.getHttpServer())
      .put(`/api/v1/locations/${ids.locationA1}/series/${seriesId}`)
      .set(
        'Authorization',
        `Bearer ${new JwtService().sign(
          { sub: userId, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
          { secret: TEST_JWT_SECRET, expiresIn: 900 },
        )}`,
      )
      .send({ fromPostId: postId });
    expect(update.status, JSON.stringify(update.body)).toBe(200);
    const following = await db.post.findMany({
      where: { seriesId, deletedAt: null, isSeriesTemplate: false, NOT: { id: postId } },
      include: { tagLinks: true },
    });
    expect(following.length).toBeGreaterThan(0);
    for (const occurrence of following) {
      expect(occurrence.categoryId).toBe(other.id);
      expect(occurrence.tagLinks).toEqual([]);
    }
  });

  it('[CAT-03.3] fila: o item copia do post; os posts nascem marcados; mudar o item vale para os que ainda vão sair', async () => {
    const category = await seedCategory('Evergreen');
    const tag = await seedTag('sempre');
    const source = await seedDraft();
    await db.post.update({ where: { id: source }, data: { categoryId: category.id } });
    await db.postTagLink.create({ data: { postId: source, tagId: tag.id, locationId: ids.locationA1 } });
    const api = await as();
    const weekday = (days: number) => isoWeekdayOfDate(addDays(localDate(new Date(), TZ), days));
    const queue = await api.createQueue({
      name: 'Dicas',
      slots: [2, 3, 4].map((d) => ({ weekday: weekday(d), time: '09:00' })),
      recycle: true,
      minRepeatDays: 7,
    });
    expect(queue.status, JSON.stringify(queue.body)).toBe(201);
    const item = await api.addItem(queue.body.id, { fromPostId: source, removeSource: true });
    expect(item.status, JSON.stringify(item.body)).toBe(201);
    await runInTenant({ agencyId: ids.agencyA, locationId: ids.locationA1 }, () =>
      app.get(QueueFillService).fill(ids.locationA1, queue.body.id),
    );
    const posts = await db.post.findMany({
      where: { queueId: queue.body.id, deletedAt: null, isSeriesTemplate: false },
      include: { tagLinks: true },
      orderBy: { queueSlotAt: 'asc' },
    });
    expect(posts.length).toBeGreaterThan(0);
    for (const post of posts) {
      expect(post.categoryId).toBe(category.id);
      expect(post.tagLinks.map((l) => l.tagId)).toEqual([tag.id]);
    }
    const detail = await api.getItem(queue.body.id, item.body.id);
    expect(detail.body.labels.category.id).toBe(category.id);
    expect(detail.body.origin).toBe('QUEUE');
    expect((await api.post(posts[0]!.id)).body.origin).toBe('QUEUE');

    // Um já publicado fica como está.
    const published = posts[0]!.id;
    await publish(published);
    const other = await seedCategory('Outra');
    const tag2 = await seedTag('nova');
    const editor = await as('EDITOR');
    expect(
      (await editor.itemLabels(queue.body.id, item.body.id, { categoryId: other.id, tagIds: [] })).status,
    ).toBe(403);
    const res = await (
      await as()
    ).itemLabels(queue.body.id, item.body.id, {
      categoryId: other.id,
      tagIds: [tag2.id],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({
      category: { id: other.id, name: 'Outra', color: 'BLUE' },
      tags: [{ id: tag2.id, name: 'nova' }],
    });
    const after = await db.post.findMany({
      where: { queueId: queue.body.id, deletedAt: null, isSeriesTemplate: false },
      include: { tagLinks: true },
    });
    // O replanejamento não roda: os mesmos posts, intocados (versão 1, sem updated_by).
    expect(after.map((p) => p.id).sort()).toEqual(posts.map((p) => p.id).sort());
    for (const post of after) {
      expect(post.version).toBe(1);
      expect(post.updatedBy).toBeNull();
      if (post.id === published) {
        expect(post.categoryId).toBe(category.id);
      } else {
        expect(post.categoryId).toBe(other.id);
        expect(post.tagLinks.map((l) => l.tagId)).toEqual([tag2.id]);
      }
    }
    const template = await db.contentQueueItem.findUniqueOrThrow({ where: { id: item.body.id } });
    expect((await labelsOfPost(template.templatePostId)).categoryId).toBe(other.id);
  });

  it('[CAT-03.1][CAT-03.3] fila: post marcado sozinho conta como mexido e fica no replanejamento', async () => {
    const tag = await seedTag('sempre');
    const source = await seedDraft();
    const api = await as();
    const weekday = (days: number) => isoWeekdayOfDate(addDays(localDate(new Date(), TZ), days));
    const queue = await api.createQueue({
      name: 'Dicas',
      slots: [2, 3, 4].map((d) => ({ weekday: weekday(d), time: '09:00' })),
      recycle: true,
      minRepeatDays: 7,
    });
    expect(queue.status, JSON.stringify(queue.body)).toBe(201);
    const item = await api.addItem(queue.body.id, { fromPostId: source, removeSource: true });
    expect(item.status, JSON.stringify(item.body)).toBe(201);
    await runInTenant({ agencyId: ids.agencyA, locationId: ids.locationA1 }, () =>
      app.get(QueueFillService).fill(ids.locationA1, queue.body.id),
    );
    const posts = await db.post.findMany({
      where: { queueId: queue.body.id, deletedAt: null, isSeriesTemplate: false },
      orderBy: { queueSlotAt: 'asc' },
      select: { id: true },
    });
    expect(posts.length).toBeGreaterThan(1);
    const [marked, untouched] = [posts[0]!.id, posts[1]!.id];
    const res = await api.labels(marked, { categoryId: null, tagIds: [tag.id] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    // Mudar os horários replaneja: os intocados saem; o marcado fica, com a tag.
    const update = await api.updateQueue(queue.body.id, {
      slots: [2, 3, 4, 5].map((d) => ({ weekday: weekday(d), time: '09:00' })),
    });
    expect(update.status, JSON.stringify(update.body)).toBe(200);
    const kept = await db.post.findUniqueOrThrow({
      where: { id: marked },
      select: { deletedAt: true, tagLinks: { select: { tagId: true } } },
    });
    expect(kept.deletedAt).toBeNull();
    expect(kept.tagLinks.map((l) => l.tagId)).toEqual([tag.id]);
    expect((await db.post.findUniqueOrThrow({ where: { id: untouched } })).deletedAt).not.toBeNull();
  });

  it('[CAT-03.4] CSV: categoria precisa existir e estar ativa; tags são criadas no commit (não na prévia)', async () => {
    const account = await db.socialAccount.findUniqueOrThrow({ where: { id: accountId } });
    const date = addDays(localDate(new Date(), TZ), 5).split('-').reverse().join('/');
    const row = (line: number, extra: object) => ({
      line,
      date,
      time: '09:00',
      accounts: account.name,
      caption: `Post ${line}`,
      ...extra,
    });
    await seedCategory('Dica');
    await seedCategory('Arquivada', ids.locationA1, true);
    await seedTag('cardiologia');
    const api = await as();

    const preview = await api.importPreview([
      row(2, { category: 'DICA', tags: '#Cardiologia|novembro|NOVEMBRO' }),
      row(3, { category: 'Não existe' }),
      row(4, { category: 'Arquivada' }),
      row(5, { tags: Array.from({ length: 11 }, (_, i) => `t${i}`).join('|') }),
    ]);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const [ok, missing, archived, tooMany] = preview.body.rows;
    expect(ok).toMatchObject({ ok: true, errors: [] });
    expect(missing.errors).toEqual([expect.objectContaining({ field: 'category' })]);
    expect(archived.errors).toEqual([expect.objectContaining({ field: 'category' })]);
    expect(tooMany.errors).toEqual([expect.objectContaining({ field: 'tags' })]);
    expect(ok).not.toHaveProperty('categoryId');
    expect(await db.postTag.count({ where: { locationId: ids.locationA1 } })).toBe(1);

    const commit = await api.importCommit([
      row(2, { category: 'dica', tags: '#Cardiologia|novembro|NOVEMBRO' }),
    ]);
    expect(commit.status, JSON.stringify(commit.body)).toBe(201);
    const post = await db.post.findFirstOrThrow({
      where: { importId: commit.body.importId },
      include: { category: true, tagLinks: { include: { tag: true } } },
    });
    expect(post.category?.name).toBe('Dica');
    expect(post.tagLinks.map((l) => l.tag.name).sort()).toEqual(['cardiologia', 'novembro']);
    expect((await api.post(post.id)).body.origin).toBe('CSV');
  });

  it('[CAT-03.5] ação em massa: definir categoria e adicionar tags (teto de 10 por post), resultado por post', async () => {
    const category = await seedCategory('Massa');
    const tags = await Promise.all(Array.from({ length: 11 }, (_, i) => seedTag(`t${i}`)));
    const [a, b, published] = [await seedDraft(), await seedDraft(), await seedDraft()];
    await publish(published);
    await db.postTagLink.createMany({
      data: tags.slice(0, 9).map((t) => ({ postId: b, tagId: t.id, locationId: ids.locationA1 })),
    });
    const foreign = await seedDraft(ids.locationA2);
    const editor = await as('EDITOR');

    const set = await editor.bulk({
      action: 'SET_CATEGORY',
      postIds: [a, published, foreign],
      categoryId: category.id,
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body).toMatchObject({ total: 3, succeeded: 2 });
    expect(set.body.failed).toEqual([expect.objectContaining({ postId: foreign, code: 'POST_NOT_FOUND' })]);
    expect(await db.post.count({ where: { id: { in: [a, published] }, categoryId: category.id } })).toBe(2);
    expect((await labelsOfPost(foreign)).categoryId).toBeNull();

    const add = await editor.bulk({
      action: 'ADD_TAGS',
      postIds: [a, b],
      tagIds: [tags[9]!.id, tags[10]!.id],
    });
    expect(add.body).toMatchObject({ total: 2, succeeded: 1 });
    expect(add.body.failed).toEqual([expect.objectContaining({ postId: b, code: 'POST_TAG_LIMIT' })]);
    expect((await labelsOfPost(a)).tagLinks).toHaveLength(2);
    expect((await labelsOfPost(b)).tagLinks).toHaveLength(9);

    const none = await editor.bulk({ action: 'SET_CATEGORY', postIds: [a], categoryId: null });
    expect(none.body.succeeded).toBe(1);
    expect((await labelsOfPost(a)).categoryId).toBeNull();

    // EDITOR marca, mas não cancela em massa.
    const cancel = await editor.bulk({ action: 'CANCEL', postIds: [a] });
    expect(cancel.status).toBe(403);

    const archived = await seedCategory('Arquivada', ids.locationA1, true);
    const refused = await editor.bulk({ action: 'SET_CATEGORY', postIds: [a], categoryId: archived.id });
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('CATEGORY_ARCHIVED');
    const audit = await db.auditLog.findFirstOrThrow({
      where: {
        action: 'post.bulk_action',
        locationId: ids.locationA1,
        data: { path: ['action'], equals: 'ADD_TAGS' },
      },
    });
    expect(audit.data).toMatchObject({ total: 2, succeeded: 1, failed: { POST_TAG_LIMIT: 1 } });
  });

  it('[CAT-03.5] ação em massa: categoria arquivada no meio do laço vira falha por post, com auditoria', async () => {
    const category = await seedCategory('Massa');
    const postIds = [await seedDraft(), await seedDraft(), await seedDraft()].sort();
    const audit = app.get(AuditService);
    const record = audit.record.bind(audit);
    let archived = false;
    const spy = vi.spyOn(audit, 'record').mockImplementation(async (...args) => {
      const result = await record(...args);
      // Outra pessoa arquiva a categoria logo depois do primeiro post marcado.
      if (args[0].action === 'post.labels_changed' && !archived) {
        archived = true;
        await db.postCategory.update({ where: { id: category.id }, data: { archivedAt: new Date() } });
      }
      return result;
    });
    try {
      const res = await (
        await as('EDITOR')
      ).bulk({ action: 'SET_CATEGORY', postIds, categoryId: category.id });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ total: 3, succeeded: 1 });
      expect(res.body.failed).toHaveLength(2);
      for (const failure of res.body.failed) {
        expect(failure).toMatchObject({
          code: 'POST_VALIDATION_FAILED',
          message: expect.stringContaining('arquivada'),
        });
      }
    } finally {
      spy.mockRestore();
    }
    expect(await db.post.count({ where: { id: { in: postIds }, categoryId: category.id } })).toBe(1);
    const log = await db.auditLog.findFirstOrThrow({
      where: {
        action: 'post.bulk_action',
        locationId: ids.locationA1,
        data: { path: ['action'], equals: 'SET_CATEGORY' },
      },
    });
    expect(log.data).toMatchObject({ total: 3, succeeded: 1, failed: { POST_VALIDATION_FAILED: 2 } });
  });

  it('[CAT-03.1][CAT-06.2] apagar categoria ou tag enquanto alguém marca → 404, nunca 500', async () => {
    const api = await as();
    for (const kind of ['category', 'tag'] as const) {
      const postId = await seedDraft();
      const category = await seedCategory(`Corrida ${kind}`);
      const tag = await seedTag(`corrida-${kind}`);
      let marking: Promise<request.Response> | undefined;
      // O apagar fica aberto (linha travada) enquanto o pedido de marcação chega.
      await db.$transaction(async (tx) => {
        if (kind === 'category') await tx.postCategory.delete({ where: { id: category.id } });
        else await tx.postTag.delete({ where: { id: tag.id } });
        marking = (
          kind === 'category'
            ? api.labels(postId, { categoryId: category.id, tagIds: [] })
            : api.labels(postId, { categoryId: null, tagIds: [tag.id] })
        ).then((res) => res);
        await new Promise((resolve) => setTimeout(resolve, 500));
      });
      const res = await marking!;
      expect(res.status, JSON.stringify(res.body)).toBe(404);
      expect(res.body.error.code).toBe(kind === 'category' ? 'CATEGORY_NOT_FOUND' : 'TAG_NOT_FOUND');
      expect(await labelsOfPost(postId)).toEqual({ categoryId: null, tagLinks: [] });
    }
  });

  it('[CAT-03.6] origem: Fila, Recorrente, CSV e Composer, nessa precedência', async () => {
    const composer = await seedDraft();
    const csv = await seedDraft();
    const imp = await db.postImport.create({
      data: {
        locationId: ids.locationA1,
        fileName: 'a.csv',
        mode: 'DRAFTS',
        rowCount: 1,
        createdCount: 1,
        scheduledCount: 0,
        createdBy: userId,
      },
    });
    await db.post.update({ where: { id: csv }, data: { importId: imp.id } });
    const res = await (await as()).list();
    const origins = Object.fromEntries((res.body.items as PostSummary[]).map((p) => [p.id, p.origin]));
    expect(origins[composer]).toBe('COMPOSER');
    expect(origins[csv]).toBe('CSV');
  });
});

describe('filtros (CAT-04.2)', () => {
  it('[CAT-04.2][CAT-NF2] calendário, lista e ids filtram por categoria (com "Sem categoria"), tag e origem', async () => {
    const day = addDays(localDate(new Date(), TZ), 3);
    const at = fromZonedParts(
      {
        ...(([y, m, d]) => ({ year: y!, month: m!, day: d! }))(day.split('-').map(Number)),
        hour: 10,
        minute: 0,
      },
      TZ,
    );
    const [withCategory, withTag, plain, imported] = await Promise.all(
      Array.from({ length: 4 }, () => seedDraft(ids.locationA1, { plannedAt: at })),
    );
    const category = await seedCategory('Dica');
    const tag = await seedTag('cardio');
    const otherTag = await seedTag('outra');
    await db.post.update({ where: { id: withCategory! }, data: { categoryId: category.id } });
    await db.postTagLink.create({ data: { postId: withTag!, tagId: tag.id, locationId: ids.locationA1 } });
    const imp = await db.postImport.create({
      data: {
        locationId: ids.locationA1,
        fileName: 'a.csv',
        mode: 'DRAFTS',
        rowCount: 1,
        createdCount: 1,
        scheduledCount: 0,
        createdBy: userId,
      },
    });
    await db.post.update({ where: { id: imported! }, data: { importId: imp.id } });
    const api = await as('VIEWER');
    const range = `from=${day}&to=${day}`;
    const calendarIds = async (filter: string) => {
      const res = await api.calendar(`${range}&${filter}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return (res.body.items as Array<{ id: string }>).map((i) => i.id).sort();
    };
    const listIds = async (filter: string) => {
      const res = await api.list(`?from=${day}&to=${day}&${filter}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return (res.body.items as Array<{ id: string }>).map((i) => i.id).sort();
    };
    const sorted = (...values: (string | undefined)[]) => (values as string[]).sort();

    for (const fetch of [calendarIds, listIds]) {
      expect(await fetch(`categoryIds=${category.id}`)).toEqual([withCategory]);
      expect(await fetch(`categoryIds=NONE`)).toEqual(sorted(withTag, plain, imported));
      expect(await fetch(`categoryIds=${category.id},NONE`)).toEqual(
        sorted(withCategory, withTag, plain, imported),
      );
      expect(await fetch(`tagIds=${tag.id},${otherTag.id}`)).toEqual([withTag]);
      expect(await fetch(`origins=CSV`)).toEqual([imported]);
      expect(await fetch(`origins=COMPOSER&categoryIds=NONE`)).toEqual(sorted(withTag, plain));
    }
    const ids2 = await api.ids(`?categoryIds=${category.id}`);
    expect(ids2.body).toEqual({ ids: [withCategory], total: 1 });

    const calendar = await api.calendar(`${range}&categoryIds=${category.id}`);
    expect(calendar.body.items[0]).toMatchObject({
      labels: { category: { id: category.id, name: 'Dica', color: 'BLUE' }, tags: [] },
      origin: 'COMPOSER',
    });
    expect(calendar.body.days).toEqual([{ date: day, count: 1 }]);

    // Spec 15: `NATIVE` é uma origem válida (nenhum post nativo aqui); fora da lista → 400.
    const native = await api.calendar(`${range}&origins=NATIVE`);
    expect(native.status).toBe(200);
    expect(native.body.items).toEqual([]);
    const bad = await api.calendar(`${range}&origins=OUTRA`);
    expect(bad.status).toBe(400);
  });
});

describe('isolamento e limites (CAT-06)', () => {
  it('[CAT-06.2] categoria e tag de outra sub-conta → 404 pela URL, no corpo e na ação em massa', async () => {
    const foreignCategory = await seedCategory('Dica', ids.locationA2);
    const foreignTag = await seedTag('cardio', ids.locationA2);
    const postId = await seedDraft();
    const api = await as();
    for (const res of [
      await api.updateCategory(foreignCategory.id, { name: 'Invadida' }),
      await api.deleteCategory(foreignCategory.id),
      await api.labels(postId, { categoryId: foreignCategory.id, tagIds: [] }),
      await api.bulk({ action: 'SET_CATEGORY', postIds: [postId], categoryId: foreignCategory.id }),
      await api.createPost({
        caption: 'x',
        targets: [{ accountId, format: 'TEXT' }],
        categoryId: foreignCategory.id,
      }),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('CATEGORY_NOT_FOUND');
    }
    for (const res of [
      await api.renameTag(foreignTag.id, { name: 'invadida' }),
      await api.deleteTag(foreignTag.id),
      await api.labels(postId, { categoryId: null, tagIds: [foreignTag.id] }),
      await api.bulk({ action: 'ADD_TAGS', postIds: [postId], tagIds: [foreignTag.id] }),
      await api.createPost({
        caption: 'x',
        targets: [{ accountId, format: 'TEXT' }],
        tagIds: [foreignTag.id],
      }),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('TAG_NOT_FOUND');
    }
    expect(await db.postCategory.findUniqueOrThrow({ where: { id: foreignCategory.id } })).toMatchObject({
      name: 'Dica',
    });
    expect(await db.postTag.count({ where: { id: foreignTag.id } })).toBe(1);
    expect(await labelsOfPost(postId)).toEqual({ categoryId: null, tagLinks: [] });
    const list = await api.categories();
    expect(list.body.items).toEqual([]);
  });

  it('[CAT-06.2][CAT-04.2] filtro com categoria ou tag de outra sub-conta (ou apagada) → 404 no calendário, na lista e nos ids', async () => {
    const day = addDays(localDate(new Date(), TZ), 3);
    const foreignCategory = await seedCategory('Dica', ids.locationA2);
    const foreignTag = await seedTag('cardio', ids.locationA2);
    const gone = await seedCategory('Apagada');
    await db.postCategory.delete({ where: { id: gone.id } });
    const own = await seedCategory('Própria');
    const api = await as('VIEWER');
    for (const [filter, code] of [
      [`categoryIds=${foreignCategory.id}`, 'CATEGORY_NOT_FOUND'],
      [`categoryIds=NONE,${gone.id}`, 'CATEGORY_NOT_FOUND'],
      [`categoryIds=${own.id},${foreignCategory.id}`, 'CATEGORY_NOT_FOUND'],
      [`tagIds=${foreignTag.id}`, 'TAG_NOT_FOUND'],
    ] as const) {
      for (const res of [
        await api.calendar(`from=${day}&to=${day}&${filter}`),
        await api.list(`?${filter}`),
        await api.ids(`?${filter}`),
      ]) {
        expect(res.status, `${filter} ${JSON.stringify(res.body)}`).toBe(404);
        expect(res.body.error.code).toBe(code);
      }
    }
    // Só "Sem categoria" e ids da própria sub-conta seguem respondendo.
    expect((await api.calendar(`from=${day}&to=${day}&categoryIds=NONE,${own.id}`)).status).toBe(200);
  });

  it('[CAT-06.3] leitura: o 121º pedido no minuto → 429 RATE_LIMITED com Retry-After', async () => {
    const api = await as();
    for (let i = 0; i < 120; i += 1) expect((await api.tags()).status).toBe(200);
    const res = await api.tags();
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });
});
