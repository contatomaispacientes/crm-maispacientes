/**
 * Posts nativos somente leitura e a origem "Publicado na rede" (spec 15, tarefa 5), com Postgres,
 * RLS e Redis reais. Os posts nativos são criados direto no banco (`posts.native` + destino
 * `PUBLISHED` com `external_id`), como a importação da tarefa 4 grava.
 */
import { randomUUID } from 'node:crypto';
import {
  HISTORY_ERROR_MESSAGES,
  localDate,
  type BulkResult,
  type CalendarResponse,
  type MetricsBreakdownResponse,
  type MetricsOverviewResponse,
  type MetricsPostsResponse,
  type Paginated,
  type PostDetail,
  type PostSummary,
} from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { McpToolsService } from '../../src/modules/mcp/mcp-tools.service';
import type { McpCall } from '../../src/modules/mcp/mcp-tenant';
import { DispatchService } from '../../src/modules/posts/dispatch.service';
import { pdfText } from '../pdf-text';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

const TZ = 'America/Sao_Paulo';
const HOUR = 3_600_000;

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let userId: string;
let ig: string;
let fb: string;
/** Publicação dos posts de teste: 2 h atrás, no mês corrente da sub-conta (o do PDF). */
let publishedAt: Date;
let day: string;

function api() {
  const token = new JwtService().sign(
    { sub: userId, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
  const base = `/api/v1/locations/${ids.locationA1}`;
  const auth = (req: request.Test) => req.set('Authorization', `Bearer ${token}`);
  const server = () => request(app.getHttpServer());
  return {
    get: (path: string, query: Record<string, string | number> = {}) =>
      auth(server().get(`${base}${path}`)).query(query),
    binary: (path: string, query: Record<string, string>) =>
      auth(server().get(`${base}${path}`))
        .query(query)
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        }),
    post: (path: string, body: unknown = {}) => auth(server().post(`${base}${path}`)).send(body as object),
    patch: (path: string, body: unknown) => auth(server().patch(`${base}${path}`)).send(body as object),
    put: (path: string, body: unknown) => auth(server().put(`${base}${path}`)).send(body as object),
    del: (path: string) => auth(server().delete(`${base}${path}`)),
  };
}

async function newAccount(platform: 'INSTAGRAM' | 'FACEBOOK') {
  const account = await db.socialAccount.create({
    data: {
      locationId: ids.locationA1,
      platform,
      authProvider: 'META_FACEBOOK',
      type: platform === 'FACEBOOK' ? 'FACEBOOK_PAGE' : 'INSTAGRAM_BUSINESS',
      externalId: randomUUID(),
      name: `Conta ${platform}`,
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return account.id;
}

async function newAsset(imported: boolean) {
  const id = randomUUID();
  await db.asset.create({
    data: {
      id,
      locationId: ids.locationA1,
      kind: 'IMAGE',
      fileName: imported ? 'capa.jpg' : 'foto.jpg',
      storageKey: `locations/${ids.locationA1}/assets/${id}`,
      mime: 'image/jpeg',
      sizeBytes: 1_000,
      width: 1080,
      height: 1080,
      status: 'READY',
      imported,
      createdBy: userId,
    },
  });
  return id;
}

interface Seed {
  native: boolean;
  likes: number;
  accountId?: string;
  coverAssetId?: string;
  queueId?: string;
}

/** Post publicado (nativo ou não) com um destino `PUBLISHED`, capa opcional e métricas. */
async function seedPublished(s: Seed) {
  const accountId = s.accountId ?? ig;
  const post = await db.post.create({
    data: {
      locationId: ids.locationA1,
      caption: s.native ? 'Post feito direto no Instagram' : 'Post do composer',
      createdBy: userId,
      native: s.native,
      ...(s.queueId && { queueId: s.queueId }),
    },
  });
  if (s.coverAssetId) {
    await db.postMedia.create({
      data: { postId: post.id, locationId: ids.locationA1, assetId: s.coverAssetId, position: 0 },
    });
  }
  const target = await db.postTarget.create({
    data: {
      postId: post.id,
      locationId: ids.locationA1,
      accountId,
      platform: accountId === fb ? 'FACEBOOK' : 'INSTAGRAM',
      format: 'PHOTO',
      status: 'PUBLISHED',
      runAt: publishedAt,
      publishedAt,
      externalId: randomUUID(),
      permalink: 'https://www.instagram.com/p/abc/',
    },
  });
  await db.postMetric.create({
    data: {
      targetId: target.id,
      locationId: ids.locationA1,
      stage: s.native ? 'IMPORT' : 'T24H',
      collectedAt: new Date(),
      done: s.native,
      reach: 100,
      likes: s.likes,
      comments: 1,
    },
  });
  return { postId: post.id, targetId: target.id };
}

const readOnly = {
  error: { code: 'POST_NATIVE_READ_ONLY', message: HISTORY_ERROR_MESSAGES.POST_NATIVE_READ_ONLY },
};

/** O conector só age por OWNER ou ADMIN (spec 14): a chamada direta ao service, sem o HTTP do MCP. */
async function mcpCall(): Promise<McpCall> {
  const owner = await db.user.create({
    data: {
      agencyId: ids.agencyA,
      name: 'Dona',
      email: `dona-${randomUUID().slice(0, 8)}@teste.local`,
      agencyRole: 'OWNER',
    },
  });
  return { identity: { agencyId: ids.agencyA, userId: owner.id, authorizationId: randomUUID() } };
}

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  await redis.flushdb();
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
});

beforeEach(async () => {
  await redis.flushdb();
  vi.restoreAllMocks();
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  await db.locationUser.updateMany({
    where: { userId, locationId: ids.locationA1 },
    data: { role: 'MANAGER' },
  });
  ig = await newAccount('INSTAGRAM');
  fb = await newAccount('FACEBOOK');
  publishedAt = new Date(Date.now() - 2 * HOUR);
  day = localDate(publishedAt, TZ);
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[HIS-02.7] post nativo somente leitura', () => {
  it('[HIS-02.7] editar, reagendar, publicar agora, cancelar, nova tentativa e decidir vencido → 409 POST_NATIVE_READ_ONLY, sem mudar nada', async () => {
    const { postId, targetId } = await seedPublished({ native: true, likes: 5 });
    const http = api();
    const before = await db.post.findUniqueOrThrow({ where: { id: postId } });
    const attempts = [
      http.patch(`/posts/${postId}`, { version: before.version, caption: 'nova' }),
      http.post(`/posts/${postId}/schedule`, { at: new Date(Date.now() + 2 * HOUR).toISOString() }),
      http.post(`/posts/${postId}/schedule`, { now: true }),
      http.post(`/posts/${postId}/cancel`),
      http.post(`/posts/${postId}/targets/${targetId}/retry`),
      http.post(`/posts/${postId}/targets/${targetId}/resolve`, { action: 'CANCEL' }),
    ];
    for (const attempt of attempts) {
      const res = await attempt;
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body).toMatchObject(readOnly);
    }
    const after = await db.post.findUniqueOrThrow({ where: { id: postId }, include: { targets: true } });
    expect(after).toMatchObject({ version: before.version, caption: before.caption, deletedAt: null });
    expect(after.targets[0]).toMatchObject({ status: 'PUBLISHED', runAt: publishedAt });
  });

  it('[HIS-02.7] aprovação: enviar, aprovar, pedir ajustes e enviar ao cliente → 409', async () => {
    await db.location.update({
      where: { id: ids.locationA1 },
      data: { approvalMode: 'INTERNAL_AND_CLIENT' },
    });
    const { postId } = await seedPublished({ native: true, likes: 5 });
    const http = api();
    for (const body of [
      { action: 'SUBMIT', version: 1 },
      { action: 'APPROVE', version: 1 },
      { action: 'REQUEST_CHANGES', version: 1, comment: 'Ajuste' },
      { action: 'SEND_TO_CLIENT', version: 1 },
    ]) {
      const res = await http.post(`/posts/${postId}/approval`, body);
      expect(res.status, body.action).toBe(409);
      expect(res.body).toMatchObject(readOnly);
    }
    expect(await db.postApprovalEvent.count({ where: { postId } })).toBe(0);
  });

  it('[HIS-02.7] ação em massa: adiar, cancelar e apagar recusam o nativo por item; o não nativo segue', async () => {
    const native = await seedPublished({ native: true, likes: 5 });
    const draft = await db.post.create({
      data: { locationId: ids.locationA1, caption: 'Rascunho', createdBy: userId },
    });
    const http = api();
    for (const body of [
      { action: 'SHIFT', postIds: [native.postId], amount: 1, unit: 'DAYS' },
      { action: 'CANCEL', postIds: [native.postId] },
      { action: 'DELETE', postIds: [native.postId, draft.id] },
    ]) {
      const res = await http.post('/posts/bulk', body);
      expect(res.status, body.action).toBe(200);
      const result = res.body as BulkResult;
      const failure = result.failed.find((f) => f.postId === native.postId);
      expect(failure, body.action).toMatchObject({ code: 'POST_NATIVE_READ_ONLY' });
    }
    expect(await db.post.findUniqueOrThrow({ where: { id: native.postId } })).toMatchObject({
      deletedAt: null,
    });
    expect((await db.post.findUniqueOrThrow({ where: { id: draft.id } })).deletedAt).not.toBeNull();
  });

  it('[HIS-02.7] "Reaproveitar na fila" de um post nativo → 409, sem item novo', async () => {
    const queue = await db.contentQueue.create({
      data: { locationId: ids.locationA1, name: 'Evergreen', slots: [600], createdBy: userId },
    });
    const { postId } = await seedPublished({ native: true, likes: 5 });
    const res = await api().post(`/queues/${queue.id}/items`, { fromPostId: postId });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject(readOnly);
    expect(await db.contentQueueItem.count({ where: { queueId: queue.id } })).toBe(0);
  });

  it('[HIS-02.7] categoria e tags continuam permitidas (rota de labels e ação em massa)', async () => {
    const { postId } = await seedPublished({ native: true, likes: 5 });
    const category = await db.postCategory.create({
      data: { locationId: ids.locationA1, name: 'Dica', nameKey: 'dica', color: 'BLUE', createdBy: userId },
    });
    const tag = await db.postTag.create({
      data: { locationId: ids.locationA1, name: 'verão', nameKey: 'verao' },
    });
    const http = api();
    const put = await http.put(`/posts/${postId}/labels`, { categoryId: category.id, tagIds: [tag.id] });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const bulk = await http.post('/posts/bulk', {
      action: 'SET_CATEGORY',
      postIds: [postId],
      categoryId: null,
    });
    expect((bulk.body as BulkResult).failed).toEqual([]);
    const post = await db.post.findUniqueOrThrow({ where: { id: postId }, include: { tagLinks: true } });
    expect(post.categoryId).toBeNull();
    expect(post.tagLinks.map((l) => l.tagId)).toEqual([tag.id]);
    expect(post.version).toBe(1);
  });

  it('[HIS-02.7] conector MCP: editar_post e apagar_post recusam com POST_NATIVE_READ_ONLY', async () => {
    const { postId } = await seedPublished({ native: true, likes: 5 });
    const tools = app.get(McpToolsService);
    const call = await mcpCall();
    const edit = tools.editarPost(call, {
      subconta_id: ids.locationA1,
      post_id: postId,
      versao: 1,
      legenda: 'nova',
    } as Parameters<McpToolsService['editarPost']>[1]);
    await expect(edit).rejects.toMatchObject({
      data: { codigo: 'POST_NATIVE_READ_ONLY', campo: 'post_id', mensagem: readOnly.error.message },
    });
    const remove = tools.apagarPost(call, { subconta_id: ids.locationA1, post_id: postId });
    await expect(remove).rejects.toMatchObject({ data: { codigo: 'POST_NATIVE_READ_ONLY' } });
    expect(await db.post.findUniqueOrThrow({ where: { id: postId } })).toMatchObject({
      deletedAt: null,
      caption: 'Post feito direto no Instagram',
    });
  });

  it('[HIS-02.9] detalhe, lista e calendário trazem `native`, a origem NATIVE e o link da rede nos destinos', async () => {
    const native = await seedPublished({ native: true, likes: 5 });
    const composer = await seedPublished({ native: false, likes: 5 });
    const http = api();
    const detail = (await http.get(`/posts/${native.postId}`)).body as PostDetail;
    expect(detail).toMatchObject({ native: true, origin: 'NATIVE', status: 'PUBLISHED' });
    const list = (await http.get('/posts')).body as Paginated<PostSummary>;
    expect(list.items.find((p) => p.id === native.postId)).toMatchObject({
      native: true,
      origin: 'NATIVE',
      targets: [{ permalink: 'https://www.instagram.com/p/abc/' }],
    });
    expect(list.items.find((p) => p.id === composer.postId)).toMatchObject({
      native: false,
      origin: 'COMPOSER',
    });
    const calendar = (await http.get('/posts/calendar', { from: day, to: day })).body as CalendarResponse;
    expect(calendar.items.find((i) => i.id === native.postId)).toMatchObject({
      native: true,
      origin: 'NATIVE',
      reschedulable: false,
      targets: [{ status: 'PUBLISHED', permalink: 'https://www.instagram.com/p/abc/' }],
    });
  });
});

describe('[HIS-02.8] Remover do CRM', () => {
  it('[HIS-02.8] apaga logicamente o post nativo sem nada na rede (nem preparo nem descarte)', async () => {
    const { postId, targetId } = await seedPublished({ native: true, likes: 5 });
    const dispatch = app.get(DispatchService);
    const take = vi.spyOn(dispatch, 'takePrepared');
    const discard = vi.spyOn(dispatch, 'discard');
    const res = await api().del(`/posts/${postId}`);
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    expect(take).not.toHaveBeenCalled();
    for (const [items] of discard.mock.calls) expect(items).toEqual([]);
    const post = await db.post.findUniqueOrThrow({ where: { id: postId } });
    expect(post.deletedAt).not.toBeNull();
    // O destino continua como estava: publicado, com o id da rede.
    expect(await db.postTarget.findUniqueOrThrow({ where: { id: targetId } })).toMatchObject({
      status: 'PUBLISHED',
    });
    const audit = await db.auditLog.findFirstOrThrow({ where: { entityId: postId, action: 'post.deleted' } });
    expect(audit.data).toMatchObject({ native: true });
    expect((await api().get(`/posts/${postId}`)).status).toBe(404);
  });

  it('[HIS-02.4][HIS-02.8] a capa importada sai com o post: sem ligação e PENDING, para a limpeza diária apagar a linha e o objeto', async () => {
    const cover = await newAsset(true);
    const { postId } = await seedPublished({ native: true, likes: 5, coverAssetId: cover });
    // Mídia de um post comum nunca é tocada pelo "Remover do CRM" de outro.
    const photo = await newAsset(false);
    await seedPublished({ native: false, likes: 1, coverAssetId: photo });
    const res = await api().del(`/posts/${postId}`);
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    expect(await db.postMedia.count({ where: { postId } })).toBe(0);
    expect(await db.asset.findUniqueOrThrow({ where: { id: cover } })).toMatchObject({
      status: 'PENDING',
      imported: true,
    });
    expect((await db.asset.findUniqueOrThrow({ where: { id: photo } })).status).toBe('READY');
  });
});

describe('[HIS-02.5] capas importadas', () => {
  it('[HIS-02.5] fora da Mídia e do listar_midia, recusadas em post novo e em uso pelo nativo', async () => {
    const cover = await newAsset(true);
    const photo = await newAsset(false);
    await seedPublished({ native: true, likes: 5, coverAssetId: cover });
    const http = api();
    const assets = (await http.get('/assets')).body as Paginated<{ id: string }>;
    const listed = assets.items.map((a) => a.id);
    expect(listed).toContain(photo);
    expect(listed).not.toContain(cover);

    const tools = app.get(McpToolsService);
    const call = await mcpCall();
    const midia = await tools.listarMidia(call, { subconta_id: ids.locationA1, pagina: 1 });
    expect(midia.midias.map((m) => m.id)).not.toContain(cover);
    expect(midia.midias.map((m) => m.id)).toContain(photo);

    const created = await http.post('/posts', {
      caption: 'Novo',
      mediaAssetIds: [cover],
      targets: [{ accountId: ig, format: 'PHOTO' }],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(404);
    expect(created.body).toMatchObject({ error: { code: 'ASSET_NOT_FOUND' } });

    const removed = await http.del(`/assets/${cover}`);
    expect(removed.status).toBe(409);
    expect(removed.body).toMatchObject({ error: { code: 'ASSET_IN_USE' } });
  });
});

describe('[HIS-02.6][HIS-03.6] origem NATIVE nas consultas', () => {
  it('[HIS-02.6] filtro Origem na lista, no calendário e nas Estatísticas', async () => {
    const native = await seedPublished({ native: true, likes: 5 });
    const composer = await seedPublished({ native: false, likes: 7 });
    const http = api();
    const list = (await http.get('/posts', { origins: 'NATIVE' })).body as Paginated<PostSummary>;
    expect(list.items.map((p) => p.id)).toEqual([native.postId]);
    const others = (await http.get('/posts', { origins: 'COMPOSER' })).body as Paginated<PostSummary>;
    expect(others.items.map((p) => p.id)).toEqual([composer.postId]);
    const calendar = (await http.get('/posts/calendar', { from: day, to: day, origins: 'NATIVE' }))
      .body as CalendarResponse;
    expect(calendar.items.map((i) => i.id)).toEqual([native.postId]);
    const metrics = (await http.get('/metrics/posts', { from: day, to: day, origins: 'NATIVE' }))
      .body as MetricsPostsResponse;
    expect(metrics.items.map((i) => i.postId)).toEqual([native.postId]);
    expect(metrics.items[0]).toMatchObject({ origin: 'NATIVE', native: true, stage: 'IMPORT' });
  });

  it('[HIS-03.6] KPIs = soma dos grupos por origem = tabela, com nativos e não nativos misturados', async () => {
    const queue = await db.contentQueue.create({
      data: { locationId: ids.locationA1, name: 'Fila', slots: [600], createdBy: userId },
    });
    await seedPublished({ native: true, likes: 10 });
    await seedPublished({ native: true, likes: 20, accountId: fb });
    await seedPublished({ native: false, likes: 40 });
    await seedPublished({ native: false, likes: 80, queueId: queue.id });
    const http = api();
    const range = { from: day, to: day };
    const overview = (await http.get('/metrics/overview', range)).body as MetricsOverviewResponse;
    const breakdown = (await http.get('/metrics/breakdown', { ...range, dimension: 'ORIGIN' }))
      .body as MetricsBreakdownResponse;
    const table = (await http.get('/metrics/posts', range)).body as MetricsPostsResponse;
    expect(overview.kpis.posts.value).toBe(4);
    const sum = (key: 'posts' | 'engagement') =>
      breakdown.groups.reduce((acc, g) => acc + (g.totals[key] ?? 0), 0);
    expect(sum('posts')).toBe(4);
    expect(sum('engagement')).toBe(overview.kpis.engagement.value);
    expect(table.total).toBe(4);
    const nativeGroup = breakdown.groups.find((g) => g.key === 'NATIVE');
    expect(nativeGroup).toMatchObject({ label: 'Publicado na rede', totals: { posts: 2, engagement: 32 } });
    expect(breakdown.groups.map((g) => g.key).sort()).toEqual(['COMPOSER', 'NATIVE', 'QUEUE']);
  });
});

describe('[HIS-03.7] CSV e PDF com a origem', () => {
  it('[HIS-03.7] CSV com "Publicado na rede" e PDF mensal com a coluna Origem', async () => {
    await seedPublished({ native: true, likes: 50 });
    await seedPublished({ native: false, likes: 5 });
    const http = api();
    const csv = await http.binary('/metrics/posts.csv', { from: day, to: day, sort: 'engagement' });
    expect(csv.status).toBe(200);
    const lines = (csv.body as Buffer).toString('utf8').split('\r\n').filter(Boolean);
    // Origem é a penúltima coluna (Colaboradores, da spec 16, é a última).
    const origins = lines.slice(1).map((line) => line.split(';').at(-2));
    expect(origins.sort()).toEqual(['Composer', 'Publicado na rede']);

    const pdf = await http.binary('/reports/monthly', { month: day.slice(0, 7) });
    expect(pdf.status).toBe(200);
    const text = pdfText(pdf.body as Buffer);
    expect(text).toContain('Origem');
    expect(text).toContain('Publicado na rede');
  });
});
