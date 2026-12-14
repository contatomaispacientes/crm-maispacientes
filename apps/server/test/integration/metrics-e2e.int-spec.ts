/**
 * Ponta a ponta das métricas (spec 04, tarefa 8, versão enxuta), com Postgres, RLS e Redis reais,
 * o scheduler (dispatcher e sweep das métricas), o worker consumindo as filas e a api: o motor
 * publica com o publisher falso, o sweep enfileira os marcos, o worker coleta com o insights falso
 * e grava, e as três rotas do dashboard mostram os números coletados, consistentes entre si.
 * O "relógio" avança movendo `published_at` (e `next_attempt_at`) para trás no banco.
 */
import { randomUUID } from 'node:crypto';
import {
  engagementOf,
  localDate,
  type MetricsDailyResponse,
  type MetricsOverviewResponse,
  type MetricsPostsResponse,
  type MetricStage,
} from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Queue } from 'bullmq';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createScheduler, createWorker } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { FakeInsights } from '../../src/integrations/social/insights/fake.insights';
import { InsightsRegistry } from '../../src/integrations/social/insights/insights-registry';
import {
  lastCompleteMetaDays,
  metaDate,
  type MetricValues,
} from '../../src/integrations/social/insights/social-insights';
import { FakePublisher } from '../../src/integrations/social/publishers/fake.publisher';
import { PublisherRegistry } from '../../src/integrations/social/publishers/publisher-registry';
import { METRICS_QUEUE, type MetricsJob } from '../../src/modules/metrics/metrics-queue';
import { type PostJob, publishQueueName } from '../../src/modules/posts/publish-queue';
import { Dispatcher } from '../../src/modules/scheduling/dispatcher';
import { MetricsSweepService } from '../../src/modules/scheduling/metrics-sweep';
import { LOCK_KEY } from '../../src/modules/scheduling/scheduler-keys';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET, TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const TZ = 'America/Sao_Paulo';
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });

let db: PrismaClient;
let redis: Redis;
let scheduler: INestApplicationContext;
let worker: INestApplicationContext;
let api: INestApplication;
let metricsQueue: Queue<MetricsJob>;
let publishQueues: Queue<PostJob>[];
let pub: Record<'INSTAGRAM' | 'FACEBOOK', FakePublisher>;
let ins: Record<'INSTAGRAM' | 'FACEBOOK', FakeInsights>;
let ids: TenantFixture;
let userId: string;

const ago = (ms: number) => new Date(Date.now() - ms);
const metric = (targetId: string) => db.postMetric.findUnique({ where: { targetId } });
const target = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id } });

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean, timeoutMs = 15_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (ok(value) || Date.now() > until) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Um ciclo do sweep agora (a marca de 5 min no Redis é apagada: cada chamada é um ciclo novo). */
async function sweepNow(): Promise<void> {
  const keys = await redis.keys('scheduler:metrics-sweep:*');
  if (keys.length > 0) await redis.del(...keys);
  await scheduler.get(MetricsSweepService).runIfDue(new Date());
}

/** O tempo passou: o destino foi publicado há `age` ms. */
const publishedAgo = (targetId: string, age: number) =>
  db.postTarget.update({ where: { id: targetId }, data: { publishedAt: ago(age) } });

async function newAccount(locationId: string, platform: 'FACEBOOK' | 'INSTAGRAM') {
  const grant = await db.socialGrant.create({
    data: {
      locationId,
      authProvider: 'META_FACEBOOK',
      externalUserId: `pessoa-${randomUUID()}`,
      status: 'ACTIVE',
      accessTokenEnc: cipher.encrypt('token-do-grant'),
      scopes: ['instagram_manage_insights', 'read_insights'],
      createdByUserId: userId,
    },
  });
  const row = await db.socialAccount.create({
    data: {
      locationId,
      grantId: grant.id,
      platform,
      authProvider: 'META_FACEBOOK',
      type: platform === 'FACEBOOK' ? 'FACEBOOK_PAGE' : 'INSTAGRAM_BUSINESS',
      externalId: `conta-${randomUUID()}`,
      name: platform === 'FACEBOOK' ? 'Página da clínica' : 'Instagram da clínica',
      accessTokenEnc: platform === 'FACEBOOK' ? cipher.encrypt('token-da-pagina') : null,
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return row.id;
}

/** Post agendado para agora (foto no Instagram, texto no Facebook), publicado pelo motor. */
async function publishViaEngine(locationId: string, accountId: string, platform: 'FACEBOOK' | 'INSTAGRAM') {
  const post = await db.post.create({
    data: { locationId, caption: `Legenda ${platform} ${randomUUID()}`, createdBy: userId },
  });
  if (platform === 'INSTAGRAM') {
    const assetId = randomUUID();
    await db.asset.create({
      data: {
        id: assetId,
        locationId,
        kind: 'IMAGE',
        fileName: 'foto.jpg',
        storageKey: `locations/${locationId}/assets/${assetId}`,
        mime: 'image/jpeg',
        sizeBytes: 500_000n,
        width: 1080,
        height: 1080,
        status: 'READY',
        createdBy: userId,
      },
    });
    await db.postMedia.create({ data: { postId: post.id, locationId, assetId, position: 0 } });
  }
  const row = await db.postTarget.create({
    data: {
      postId: post.id,
      locationId,
      accountId,
      platform,
      format: platform === 'INSTAGRAM' ? 'PHOTO' : 'TEXT',
      status: 'SCHEDULED',
      runAt: ago(5_000),
    },
  });
  return row.id;
}

/** Dispatcher + worker até todos os destinos ficarem `PUBLISHED`; devolve o id do post na rede. */
async function publishAll(targetIds: string[]): Promise<Record<string, string>> {
  await scheduler.get(Dispatcher).tick();
  const out: Record<string, string> = {};
  for (const id of targetIds) {
    const row = await waitFor(
      () => target(id),
      (t) => t.status === 'PUBLISHED',
    );
    expect(row.status, `destino ${id} publicado`).toBe('PUBLISHED');
    expect(row.publishedAt).toBeInstanceOf(Date);
    out[id] = row.externalId!;
  }
  return out;
}

const collected = (targetIds: string[], stage: MetricStage) =>
  waitFor(
    () => Promise.all(targetIds.map(metric)),
    (rows) => rows.every((m) => m?.stage === stage && m.failures === 0),
  );

function client(locationId = ids.locationA1) {
  const token = new JwtService().sign(
    { sub: userId, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
  const get = (path: string, query: Record<string, string | number>) =>
    request(api.getHttpServer())
      .get(`/api/v1/locations/${locationId}/metrics${path}`)
      .set('Authorization', `Bearer ${token}`)
      .query(query);
  return {
    overview: (q: Record<string, string | number>) => get('/overview', q),
    daily: (q: Record<string, string | number>) => get('/daily', q),
    posts: (q: Record<string, string | number>) => get('/posts', q),
  };
}

/** Os últimos 10 dias locais até hoje: cobre T+7d e os dias da Meta da coleta diária. */
const range = () => ({ from: localDate(ago(9 * DAY), TZ), to: localDate(new Date(), TZ) });

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  Object.assign(process.env, testEnv());
  // Outra instância tem a trava: o ciclo de fundo do scheduler não roda; o teste chama o
  // dispatcher e o sweep na hora certa.
  await redis.set(LOCK_KEY, 'outra-instancia', 'PX', 10 * 60_000);
  scheduler = await createScheduler();
  worker = await createWorker();
  api = await createTestApi();
  metricsQueue = worker.get<Queue<MetricsJob>>(getQueueToken(METRICS_QUEUE));
  publishQueues = (['INSTAGRAM', 'FACEBOOK'] as const).map((p) =>
    worker.get<Queue<PostJob>>(getQueueToken(publishQueueName(p))),
  );
});

beforeEach(async () => {
  // O dispatcher e o sweep varrem todas as sub-contas: o que sobrou dos outros arquivos fica de fora.
  await db.postTarget.updateMany({
    where: { status: { in: ['SCHEDULED', 'QUEUED', 'PUBLISHING', 'RETRYING', 'ON_HOLD'] } },
    data: { status: 'CANCELED' },
  });
  await db.postComment.updateMany({
    where: { status: { in: ['PENDING', 'SENDING', 'RETRYING'] } },
    data: { status: 'FAILED', nextAttemptAt: null, leaseUntil: null },
  });
  await db.socialAccount.updateMany({
    where: { status: 'ACTIVE' },
    data: { status: 'NEEDS_REAUTH', statusReason: 'AUTH_ERROR' },
  });
  await metricsQueue.obliterate({ force: true });
  for (const q of publishQueues) await q.obliterate({ force: true });
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  const registry = worker.get(InsightsRegistry);
  const publishers = worker.get(PublisherRegistry);
  ins = {
    INSTAGRAM: registry.get('INSTAGRAM') as FakeInsights,
    FACEBOOK: registry.get('FACEBOOK') as FakeInsights,
  };
  pub = {
    INSTAGRAM: publishers.get('INSTAGRAM') as FakePublisher,
    FACEBOOK: publishers.get('FACEBOOK') as FakePublisher,
  };
  for (const fake of [...Object.values(ins), ...Object.values(pub)]) fake.reset();
});

afterAll(async () => {
  await metricsQueue.obliterate({ force: true });
  await redis.del(LOCK_KEY);
  await api.close();
  await worker.close();
  await scheduler.close();
  redis.disconnect();
  await db.$disconnect();
});

describe('[MET-01][MET-02][MET-04][MET-07] publicar → coletar → dashboard', () => {
  it('[MET-01.1][MET-01.2][MET-02.1][MET-04.2][MET-04.4][MET-05.1][MET-07.1][MET-07.2][MET-08.2] marcos 1h, 24h e 7d e a coleta diária chegam ao dashboard, consistentes e isolados', async () => {
    const igAccount = await newAccount(ids.locationA1, 'INSTAGRAM');
    const fbAccount = await newAccount(ids.locationA1, 'FACEBOOK');
    // Segunda sub-conta, com dados próprios passando pelo mesmo caminho.
    const otherAccount = await newAccount(ids.locationA2, 'FACEBOOK');

    const igTarget = await publishViaEngine(ids.locationA1, igAccount, 'INSTAGRAM');
    const fbTarget = await publishViaEngine(ids.locationA1, fbAccount, 'FACEBOOK');
    const otherTarget = await publishViaEngine(ids.locationA2, otherAccount, 'FACEBOOK');
    const external = await publishAll([igTarget, fbTarget, otherTarget]);
    expect(external[igTarget]).toMatch(/^fake-instagram-/);
    expect(external[fbTarget]).toMatch(/^fake-facebook-/);

    ins.INSTAGRAM.followers.set(igAccount, 1500);
    ins.FACEBOOK.followers.set(fbAccount, 800);
    ins.FACEBOOK.followers.set(otherAccount, 99_999);
    ins.INSTAGRAM.dayValues = { reach: 700, views: 1100 };
    ins.FACEBOOK.dayValues = { reach: 300, views: 400 };
    const values = (stage: number): Record<string, MetricValues> => ({
      [external[igTarget]!]: {
        views: 100 * stage,
        reach: 80 * stage,
        likes: 10 * stage,
        comments: 2 * stage,
        shares: stage,
        saves: 3 * stage,
      },
      [external[fbTarget]!]: {
        views: 50 * stage,
        reach: 40 * stage,
        likes: 5 * stage,
        comments: stage,
        shares: 2 * stage,
        saves: null,
      },
      [external[otherTarget]!]: {
        views: 9000,
        reach: 9000,
        likes: 9000,
        comments: 9000,
        shares: 9000,
        saves: null,
      },
    });
    const setValues = (stage: number) => {
      for (const [id, v] of Object.entries(values(stage))) {
        ins.INSTAGRAM.postValues.set(id, v);
        ins.FACEBOOK.postValues.set(id, v);
      }
    };
    const mine = [igTarget, fbTarget, otherTarget];

    // Recém-publicado: o sweep ainda não pede marco nenhum (só a coleta diária das contas).
    const sweepStarted = new Date();
    await sweepNow();
    await waitFor(
      () => db.metricSync.findMany({ where: { accountId: { in: [igAccount, fbAccount, otherAccount] } } }),
      (rows) => rows.length === 3 && rows.every((r) => r.lastSuccessAt != null),
    );
    expect(await Promise.all(mine.map(metric))).toEqual([null, null, null]);

    // T+1h, T+24h e T+7d.
    const stages: [MetricStage, number, number][] = [
      ['T1H', 1, HOUR + MINUTE],
      ['T24H', 2, DAY + MINUTE],
      ['T7D', 3, 7 * DAY + MINUTE],
    ];
    for (const [stage, factor, age] of stages) {
      setValues(factor);
      for (const id of mine) await publishedAgo(id, age);
      await sweepNow();
      const rows = await collected(mine, stage);
      expect(
        rows.map((m) => m?.stage),
        `marco ${stage}`,
      ).toEqual([stage, stage, stage]);
      expect(rows[0]).toMatchObject({ views: 100 * factor, reach: 80 * factor, saves: 3 * factor });
      expect(rows[1]).toMatchObject({ views: 50 * factor, reach: 40 * factor, saves: null });
    }
    // Um snapshot por marco; T+7d congela e o sweep não pede mais nada.
    const snaps = await db.postMetricSnapshot.findMany({ where: { targetId: igTarget } });
    expect(snaps.map((s) => s.stage).sort()).toEqual(['T1H', 'T24H', 'T7D']);
    expect((await metric(igTarget))?.done).toBe(true);
    const calls = () =>
      [...ins.INSTAGRAM.postCalls, ...ins.FACEBOOK.postCalls].filter((c) =>
        Object.values(external).includes(c.externalPostId),
      ).length;
    expect(calls()).toBe(9);
    await sweepNow();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(calls()).toBe(9);

    // Dashboard da sub-conta A1.
    const http = client();
    const q = range();
    const posts = await http.posts({ ...q, sort: 'engagement', order: 'desc' });
    expect(posts.status).toBe(200);
    const table = posts.body as MetricsPostsResponse;
    expect(table.total).toBe(2);
    expect(table.items.map((i) => i.targetId)).toEqual([igTarget, fbTarget]);
    const [igRow, fbRow] = table.items;
    expect(igRow).toMatchObject({
      platform: 'INSTAGRAM',
      accountId: igAccount,
      stage: 'T7D',
      views: 300,
      reach: 240,
      likes: 30,
      comments: 6,
      shares: 3,
      saves: 9,
      engagement: 48,
      permalink: expect.stringContaining(external[igTarget]!),
    });
    expect(igRow!.engagementRate).toBeCloseTo(48 / 240, 10);
    expect(igRow!.collectedAt).not.toBeNull();
    expect(fbRow).toMatchObject({
      platform: 'FACEBOOK',
      stage: 'T7D',
      views: 150,
      reach: 120,
      likes: 15,
      comments: 3,
      shares: 6,
      saves: null,
      engagement: 24,
    });
    expect(table.totals).toMatchObject({
      posts: 2,
      views: 450,
      reach: 360,
      likes: 45,
      comments: 9,
      shares: 9,
      saves: 9,
      engagement: 72,
    });
    expect(table.totals.engagementRate).toBeCloseTo(72 / 360, 10);

    // KPI = soma da tabela = total (MET-07.1), da coleta guardada (MET-07.2: nenhuma chamada nova).
    const callsBefore = calls();
    const overview = (await http.overview(q)).body as MetricsOverviewResponse;
    const sum = (key: 'views' | 'reach' | 'likes' | 'comments' | 'shares' | 'saves' | 'engagement') =>
      table.items.reduce((acc, i) => acc + (i[key] ?? 0), 0);
    expect(overview.kpis.posts.value).toBe(table.items.length);
    for (const key of ['views', 'reach', 'likes', 'comments', 'shares', 'saves', 'engagement'] as const) {
      expect(overview.kpis[key].value, key).toBe(sum(key));
      expect(overview.kpis[key].value, key).toBe(table.totals[key]);
    }
    expect(overview.kpis.engagement.value).toBe(
      table.items.reduce((acc, i) => acc + (engagementOf(i) ?? 0), 0),
    );
    expect(overview.kpis.engagementRate.value).toBeCloseTo(sum('engagement') / sum('reach'), 10);
    // Ranking = mesma base.
    const top = (await http.posts({ ...q, sort: 'engagement', order: 'desc', pageSize: 5 }))
      .body as MetricsPostsResponse;
    expect(top.items.map((i) => [i.targetId, i.engagement])).toEqual(
      table.items.map((i) => [i.targetId, i.engagement]),
    );

    // Coleta diária: seguidores no KPI e na série, alcance da conta nos dias da Meta.
    expect(overview.kpis.followers.value).toBe(1500 + 800);
    expect(overview.freshness.accounts.map((a) => [a.accountId, a.alert]).sort()).toEqual(
      [
        [igAccount, null],
        [fbAccount, null],
      ].sort(),
    );
    expect(new Date(overview.freshness.oldestSuccessAt!).getTime()).toBeGreaterThanOrEqual(
      sweepStarted.getTime(),
    );
    const daily = (await http.daily(q)).body as MetricsDailyResponse;
    const byDate = new Map(daily.days.map((d) => [d.date, d]));
    expect(byDate.get(localDate(new Date(), TZ))?.followers).toBe(2300);
    const { since, until } = lastCompleteMetaDays(sweepStarted, 2);
    for (const date of [metaDate(since), metaDate(new Date(until.getTime() - 1))]) {
      expect(byDate.get(date), `dia da Meta ${date}`).toMatchObject({
        accountReach: 1000,
        accountViews: 1500,
      });
    }
    // Barras: os dois posts no dia local da publicação, com o engajamento da tabela.
    const publishedDays = new Set(table.items.map((i) => localDate(new Date(i.publishedAt), TZ)));
    const seriesPosts = daily.days.reduce((acc, d) => acc + d.posts, 0);
    const seriesEngagement = daily.days.reduce((acc, d) => acc + d.engagement, 0);
    expect(seriesPosts).toBe(2);
    expect(seriesEngagement).toBe(72);
    for (const day of publishedDays) expect(byDate.get(day)!.posts).toBeGreaterThan(0);
    expect(calls()).toBe(callsBefore);

    // Isolamento: os dados da A2 foram coletados, mas não aparecem na A1 e a A1 não lê a A2.
    expect((await metric(otherTarget))?.reach).toBe(9000);
    expect(JSON.stringify([table, overview, daily])).not.toContain(otherTarget);
    expect(JSON.stringify([table, overview, daily])).not.toContain(otherAccount);
    const foreign = client(ids.locationA2);
    for (const res of [await foreign.overview(q), await foreign.daily(q), await foreign.posts(q)]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('LOCATION_NOT_FOUND');
    }
    const otherInFilter = await http.posts({ ...q, accountIds: otherAccount });
    expect(otherInFilter.status).toBe(404);
    expect(otherInFilter.body.error.code).toBe('SOCIAL_ACCOUNT_NOT_FOUND');
  });

  it('[MET-01.4][MET-03.2][MET-03.3] falha temporária: espera, novo job do sweep e sucesso que limpa o alerta', async () => {
    const igAccount = await newAccount(ids.locationA1, 'INSTAGRAM');
    // Coleta diária já feita hoje: só a coleta do post mexe na sincronização da conta.
    await db.metricSync.create({
      data: {
        accountId: igAccount,
        locationId: ids.locationA1,
        lastSuccessAt: ago(HOUR),
        nextRunAt: new Date(Date.now() + DAY),
      },
    });
    const igTarget = await publishViaEngine(ids.locationA1, igAccount, 'INSTAGRAM');
    const external = await publishAll([igTarget]);
    ins.INSTAGRAM.postValues.set(external[igTarget]!, {
      views: 1200,
      reach: 900,
      likes: 40,
      comments: 5,
      shares: 3,
      saves: 7,
    });
    await publishedAgo(igTarget, HOUR + MINUTE);
    const http = client();
    const q = range();

    // 1ª tentativa: a rede limita. Espera de 15 min no banco, nada exibido ainda.
    ins.INSTAGRAM.willPost({ type: 'temporary', kind: 'RATE_LIMITED' });
    await sweepNow();
    const failed = await waitFor(
      () => metric(igTarget),
      (m) => m?.failures === 1,
    );
    expect(failed).toMatchObject({ failures: 1, stage: null, lastError: 'RATE_LIMITED', collectedAt: null });
    expect(failed!.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 14 * MINUTE);

    let overview = (await http.overview(q)).body as MetricsOverviewResponse;
    expect(overview.freshness.accounts).toEqual([
      expect.objectContaining({ accountId: igAccount, alert: 'RATE_LIMITED' }),
    ]);
    let table = (await http.posts(q)).body as MetricsPostsResponse;
    expect(table.items[0]).toMatchObject({ targetId: igTarget, stage: null, collectedAt: null, reach: null });
    expect(overview.kpis.posts.value).toBe(1);
    expect(overview.kpis.reach.value).toBe(table.totals.reach);

    // Ainda esperando: o sweep não pede de novo.
    await sweepNow();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(ins.INSTAGRAM.postCalls.filter((c) => c.externalPostId === external[igTarget])).toHaveLength(1);

    // Passaram os 15 min: o sweep gera um job novo e a coleta dá certo.
    await db.postMetric.update({ where: { targetId: igTarget }, data: { nextAttemptAt: ago(MINUTE) } });
    await sweepNow();
    const ok = await collected([igTarget], 'T1H');
    expect(ok[0]).toMatchObject({
      stage: 'T1H',
      reach: 900,
      failures: 0,
      lastError: null,
      nextAttemptAt: null,
    });
    expect(ins.INSTAGRAM.postCalls.filter((c) => c.externalPostId === external[igTarget])).toHaveLength(2);

    overview = (await http.overview(q)).body as MetricsOverviewResponse;
    expect(overview.freshness.accounts).toEqual([
      expect.objectContaining({ accountId: igAccount, alert: null }),
    ]);
    table = (await http.posts(q)).body as MetricsPostsResponse;
    expect(table.items[0]).toMatchObject({ stage: 'T1H', reach: 900, likes: 40, saves: 7, engagement: 55 });
    expect(table.items[0]!.collectedAt).not.toBeNull();
    expect(overview.kpis.reach.value).toBe(900);
    expect(overview.kpis.engagement.value).toBe(table.totals.engagement);
    expect(overview.kpis.engagementRate.value).toBeCloseTo(55 / 900, 10);
  });
});
