/**
 * API de métricas (spec 04, tarefa 6): KPIs, série diária e tabela da mesma base, período no fuso
 * da sub-conta (America/Sao_Paulo, UTC−3), frescor, isolamento e volume, com Postgres e RLS reais.
 */
import { randomUUID } from 'node:crypto';
import {
  engagementBaseOf,
  engagementOf,
  engagementRateOf,
  type MetricsDailyResponse,
  type MetricsOverviewResponse,
  type MetricsPostItem,
  type MetricsPostsResponse,
  type MetricLadderStage,
} from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { PrismaClient, SocialPlatform } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let userId: string;
let userB: string;
let ig: string;
let fb: string;

const HOUR = 3_600_000;
const RANGE = { from: '2027-03-01', to: '2027-03-31' };

function tokenOf(sub: string, agencyId: string) {
  return new JwtService().sign(
    { sub, agencyId, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
}

async function as(role: 'MANAGER' | 'VIEWER' = 'MANAGER', locationId = ids.locationA1) {
  await db.locationUser.updateMany({ where: { userId, locationId: ids.locationA1 }, data: { role } });
  const token = tokenOf(userId, ids.agencyA);
  const get = (path: string, query: Record<string, string | number>) =>
    request(app.getHttpServer())
      .get(`/api/v1/locations/${locationId}/metrics${path}`)
      .set('Authorization', `Bearer ${token}`)
      .query(query);
  return {
    overview: (q: Record<string, string | number> = RANGE) => get('/overview', q),
    daily: (q: Record<string, string | number> = RANGE) => get('/daily', q),
    posts: (q: Record<string, string | number> = RANGE) => get('/posts', q),
  };
}

async function newAccount(
  locationId: string,
  platform: SocialPlatform,
  { name = `Conta ${platform}`, status = 'ACTIVE' as 'ACTIVE' | 'NEEDS_REAUTH' | 'DISCONNECTED' } = {},
) {
  const account = await db.socialAccount.create({
    data: {
      locationId,
      platform,
      authProvider: platform === 'TIKTOK' ? 'TIKTOK' : platform === 'YOUTUBE' ? 'GOOGLE' : 'META_FACEBOOK',
      type:
        platform === 'FACEBOOK'
          ? 'FACEBOOK_PAGE'
          : platform === 'TIKTOK'
            ? 'TIKTOK_PROFILE'
            : platform === 'YOUTUBE'
              ? 'YOUTUBE_CHANNEL'
              : 'INSTAGRAM_BUSINESS',
      externalId: randomUUID(),
      name,
      status,
      ...(status === 'NEEDS_REAUTH' && { statusReason: 'TOKEN_EXPIRED' as const }),
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return account.id;
}

type Metrics = Partial<Record<'views' | 'reach' | 'likes' | 'comments' | 'shares' | 'saves', number | null>>;

interface SeedPublished {
  accountId: string;
  platform?: SocialPlatform;
  publishedAt: Date;
  metrics?: Metrics | null;
  stage?: MetricLadderStage | null;
  done?: boolean;
  caption?: string;
  status?: 'PUBLISHED' | 'FAILED';
  deleted?: boolean;
  locationId?: string;
}

/** Destino publicado direto no banco, com o último valor coletado (ou sem coleta). */
async function seedPublished(s: SeedPublished) {
  const locationId = s.locationId ?? ids.locationA1;
  const createdBy = locationId === ids.locationB1 ? userB : userId;
  const post = await db.post.create({
    data: {
      locationId,
      caption: s.caption ?? 'Legenda',
      createdBy,
      ...(s.deleted && { deletedAt: new Date() }),
    },
  });
  const status = s.status ?? 'PUBLISHED';
  const target = await db.postTarget.create({
    data: {
      postId: post.id,
      locationId,
      accountId: s.accountId,
      platform: s.platform ?? (s.accountId === ig ? 'INSTAGRAM' : 'FACEBOOK'),
      format: 'PHOTO',
      status,
      runAt: s.publishedAt,
      publishedAt: status === 'PUBLISHED' ? s.publishedAt : null,
      permalink: `https://rede.example/p/${post.id}`,
      externalId: randomUUID(),
    },
  });
  if (s.metrics !== null) {
    const m = s.metrics ?? {};
    await db.postMetric.create({
      data: {
        targetId: target.id,
        locationId,
        stage: s.stage === undefined ? 'T24H' : s.stage,
        collectedAt: s.stage === null ? null : new Date(s.publishedAt.getTime() + 24 * HOUR),
        done: s.done ?? false,
        views: m.views ?? null,
        reach: m.reach ?? null,
        likes: m.likes ?? null,
        comments: m.comments ?? null,
        shares: m.shares ?? null,
        saves: m.saves ?? null,
      },
    });
  }
  return { postId: post.id, targetId: target.id };
}

async function accountDay(accountId: string, date: string, values: { followers?: number; reach?: number }) {
  await db.accountMetricsDaily.create({
    data: {
      accountId,
      locationId: ids.locationA1,
      date: new Date(date),
      followers: values.followers ?? null,
      reach: values.reach ?? null,
      collectedAt: new Date(),
    },
  });
}

/** Todas as páginas da tabela. */
async function allPages(api: Awaited<ReturnType<typeof as>>, query: Record<string, string | number>) {
  const items: MetricsPostItem[] = [];
  let first: MetricsPostsResponse | undefined;
  for (let page = 1; ; page++) {
    const res = await api.posts({ ...query, page, pageSize: 7 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body as MetricsPostsResponse;
    first ??= body;
    items.push(...body.items);
    if (body.items.length < 7) break;
  }
  return { items, first: first! };
}

const sumOf = (
  items: MetricsPostItem[],
  key: 'views' | 'reach' | 'likes' | 'comments' | 'shares' | 'saves' | 'engagement',
) => {
  const values = items.map((i) => i[key]).filter((v): v is number => v !== null);
  return values.length === 0 ? null : values.reduce((a, b) => a + b, 0);
};

/** Gerador determinístico (os casos se repetem a cada execução). */
function rng(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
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
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  userB = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationB1 } })).userId;
  ig = await newAccount(ids.locationA1, 'INSTAGRAM');
  fb = await newAccount(ids.locationA1, 'FACEBOOK');
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[MET-07] consistência KPI × tabela × ranking', () => {
  it('[MET-07.1][MET-04.4][MET-06.2][MTY-03.2] soma da tabela em todas as páginas = total = KPI, com filtros aleatórios e as quatro redes', async () => {
    const random = rng(42);
    const ig2 = await newAccount(ids.locationA1, 'INSTAGRAM', { name: 'Outra IG' });
    const tt = await newAccount(ids.locationA1, 'TIKTOK');
    const yt = await newAccount(ids.locationA1, 'YOUTUBE');
    const accounts = [ig, fb, ig2, tt, yt];
    const platformOf = (id: string): SocialPlatform =>
      id === fb ? 'FACEBOOK' : id === tt ? 'TIKTOK' : id === yt ? 'YOUTUBE' : 'INSTAGRAM';
    const pick = (n: number) => (random() < 0.2 ? null : Math.floor(random() * n));
    for (let i = 0; i < 70; i++) {
      const accountId = accounts[i % accounts.length]!;
      const platform = platformOf(accountId);
      // TikTok e YouTube não informam alcance; o YouTube não dá compartilhamentos (spec 10, seção 2).
      const noReach = platform === 'TIKTOK' || platform === 'YOUTUBE';
      await seedPublished({
        accountId,
        platform,
        // Março inteiro e alguns dias antes e depois.
        publishedAt: new Date(Date.UTC(2027, 1, 25) + Math.floor(random() * 40 * 24) * HOUR),
        metrics:
          random() < 0.15
            ? null
            : {
                views: random() < 0.1 ? 0 : pick(5000),
                reach: noReach ? null : random() < 0.1 ? 0 : pick(3000),
                likes: pick(300),
                comments: pick(50),
                shares: platform === 'YOUTUBE' ? null : pick(40),
                saves: accountId === fb || noReach ? null : pick(30),
              },
        deleted: random() < 0.05,
        status: random() < 0.05 ? 'FAILED' : 'PUBLISHED',
      });
    }
    const api = await as('VIEWER');
    const filters: Array<Record<string, string>> = [
      RANGE,
      { from: '2027-03-05', to: '2027-03-20' },
      { ...RANGE, platforms: 'INSTAGRAM' },
      { ...RANGE, platforms: 'FACEBOOK' },
      { ...RANGE, platforms: 'TIKTOK,YOUTUBE' },
      { ...RANGE, platforms: 'INSTAGRAM,FACEBOOK,TIKTOK,YOUTUBE' },
      { ...RANGE, accountIds: `${ig},${ig2}` },
      { ...RANGE, accountIds: `${tt},${fb}` },
      { from: '2027-02-20', to: '2027-04-10', accountIds: fb },
    ];
    for (const filter of filters) {
      const label = JSON.stringify(filter);
      const { items, first } = await allPages(api, filter);
      const kpis = ((await api.overview(filter)).body as MetricsOverviewResponse).kpis;
      expect(items.length, label).toBe(first.total);
      expect(first.totals.posts, label).toBe(items.length);
      expect(kpis.posts.value, label).toBe(items.length);
      expect(new Set(items.map((i) => i.targetId)).size, label).toBe(items.length);
      for (const key of ['views', 'reach', 'likes', 'comments', 'shares', 'saves', 'engagement'] as const) {
        expect(first.totals[key], `${label} ${key}`).toBe(sumOf(items, key));
        expect(kpis[key].value, `${label} ${key}`).toBe(first.totals[key]);
      }
      // Taxa a partir dos totais: Σ engajamento ÷ Σ base dos posts com base (alcance > 0, senão
      // visualizações > 0; MTY-03.2).
      const withBase = items.filter((i) => engagementBaseOf(i.reach, i.views) !== null);
      const rate =
        withBase.length === 0
          ? null
          : withBase.reduce((a, i) => a + (i.engagement ?? 0), 0) /
            withBase.reduce((a, i) => a + engagementBaseOf(i.reach, i.views)!, 0);
      if (rate === null) expect(first.totals.engagementRate, label).toBeNull();
      else expect(first.totals.engagementRate, label).toBeCloseTo(rate, 12);
      expect(kpis.engagementRate.value, label).toBe(first.totals.engagementRate);
      for (const item of items) {
        expect(item.engagement).toBe(engagementOf(item));
        const expectedRate = engagementRateOf(item.engagement, engagementBaseOf(item.reach, item.views));
        if (expectedRate === null) expect(item.engagementRate, label).toBeNull();
        else expect(item.engagementRate, label).toBeCloseTo(expectedRate, 12);
      }
      if (filter.platforms === 'TIKTOK,YOUTUBE') {
        expect(items.length, label).toBeGreaterThan(0);
        expect(items.every((i) => i.platform === 'TIKTOK' || i.platform === 'YOUTUBE')).toBe(true);
        // Sem alcance, a taxa existe pelas visualizações.
        expect(first.totals.reach, label).toBeNull();
        expect(first.totals.engagementRate, label).not.toBeNull();
      }
      // MET-06.3: o ranking são os 5 primeiros por engajamento, da mesma base.
      const top = (
        (await api.posts({ ...filter, sort: 'engagement', order: 'desc', pageSize: 5 }))
          .body as MetricsPostsResponse
      ).items;
      const expected = [...items]
        .sort((a, b) => (b.engagement ?? -1) - (a.engagement ?? -1))
        .slice(0, 5)
        .map((i) => i.engagement);
      expect(
        top.map((i) => i.engagement),
        label,
      ).toEqual(expected);
    }
  });
});

describe('[MET-04] período, fuso e comparação', () => {
  it('[MET-04.1][MET-05.1] post às 23:30 de São Paulo cai no dia local, não no dia UTC', async () => {
    // 2027-03-10 23:30 em São Paulo = 2027-03-11 02:30Z.
    await seedPublished({
      accountId: ig,
      publishedAt: new Date('2027-03-11T02:30:00Z'),
      metrics: { likes: 4 },
    });
    await seedPublished({
      accountId: ig,
      publishedAt: new Date('2027-03-11T03:00:00Z'),
      metrics: { likes: 1 },
    });
    const api = await as();
    const day10 = (await api.posts({ from: '2027-03-10', to: '2027-03-10' })).body as MetricsPostsResponse;
    expect(day10.total).toBe(1);
    expect(day10.items[0]!.likes).toBe(4);
    const daily = (await api.daily({ from: '2027-03-10', to: '2027-03-11' })).body as MetricsDailyResponse;
    expect(daily.days.map((d) => [d.date, d.posts, d.engagement])).toEqual([
      ['2027-03-10', 1, 4],
      ['2027-03-11', 1, 1],
    ]);
  });

  it('[MET-04.3] compara com o período anterior de mesma duração; base zero ou nula mostra "—"', async () => {
    await seedPublished({
      accountId: ig,
      publishedAt: new Date('2027-03-12T15:00:00Z'),
      metrics: { reach: 300, likes: 30 },
    });
    await seedPublished({
      accountId: fb,
      publishedAt: new Date('2027-03-13T15:00:00Z'),
      metrics: { reach: 100, likes: 10 },
    });
    // Período anterior de 10/03–14/03 é 05/03–09/03.
    await seedPublished({
      accountId: ig,
      publishedAt: new Date('2027-03-07T15:00:00Z'),
      metrics: { reach: 200, likes: 0 },
    });
    const res = await (await as()).overview({ from: '2027-03-10', to: '2027-03-14' });
    expect(res.status).toBe(200);
    const body = res.body as MetricsOverviewResponse;
    expect(body.range).toEqual({
      from: '2027-03-10',
      to: '2027-03-14',
      previousFrom: '2027-03-05',
      previousTo: '2027-03-09',
    });
    expect(body.kpis.posts).toEqual({ value: 2, previous: 1, deltaPct: 100 });
    expect(body.kpis.reach).toEqual({ value: 400, previous: 200, deltaPct: 100 });
    expect(body.kpis.likes).toEqual({ value: 40, previous: 0, deltaPct: null });
    expect(body.kpis.saves).toEqual({ value: null, previous: null, deltaPct: null });
    expect(body.kpis.engagementRate.value).toBeCloseTo(0.1, 12);
  });

  it('[MET-04.2] seguidores no fim e crescimento, só contas com foto nas duas pontas', async () => {
    await accountDay(ig, '2027-02-28', { followers: 1000 });
    await accountDay(ig, '2027-03-31', { followers: 1100 });
    await accountDay(fb, '2027-03-15', { followers: 500 });
    const body = (await (await as()).overview()).body as MetricsOverviewResponse;
    expect(body.kpis.followers.value).toBe(1600);
    expect(body.kpis.followerGrowth.value).toBe(100);
    expect(body.kpis.followers.previous).toBe(1000);
  });

  it('[MET-04.2][MET-05.1] conta desconectada fica fora de seguidores e da série diária, salvo pedida pelo id', async () => {
    const gone = await newAccount(ids.locationA1, 'INSTAGRAM', {
      name: 'Desconectada',
      status: 'DISCONNECTED',
    });
    await accountDay(ig, '2027-03-01', { followers: 16, reach: 9 });
    await accountDay(gone, '2027-03-01', { followers: 10621, reach: 7532 });
    const api = await as();
    const overview = (await api.overview()).body as MetricsOverviewResponse;
    expect(overview.kpis.followers.value).toBe(16);
    const daily = (await api.daily({ from: '2027-03-01', to: '2027-03-01' })).body as MetricsDailyResponse;
    expect(daily.days[0]).toMatchObject({ followers: 16, accountReach: 9 });

    // Pedida pelo id, a desconectada volta (histórico da conta).
    const only = (await api.overview({ ...RANGE, accountIds: gone })).body as MetricsOverviewResponse;
    expect(only.kpis.followers.value).toBe(10621);
    const onlyDaily = (await api.daily({ from: '2027-03-01', to: '2027-03-01', accountIds: gone }))
      .body as MetricsDailyResponse;
    expect(onlyDaily.days[0]).toMatchObject({ followers: 10621, accountReach: 7532 });
  });

  it('[MET-01.8] post apagado e destino não publicado ficam de fora', async () => {
    const at = new Date('2027-03-10T15:00:00Z');
    await seedPublished({ accountId: ig, publishedAt: at, metrics: { likes: 1 }, deleted: true });
    await seedPublished({ accountId: ig, publishedAt: at, metrics: { likes: 1 }, status: 'FAILED' });
    const kept = await seedPublished({ accountId: fb, publishedAt: at, metrics: { likes: 2 } });
    const body = (await (await as()).posts()).body as MetricsPostsResponse;
    expect(body.items.map((i) => i.targetId)).toEqual([kept.targetId]);
  });

  it('[MET-04.1] período invertido, maior que 93 dias, ordenação fora da lista e chave extra → 400', async () => {
    const api = await as();
    for (const res of [
      await api.overview({ from: '2027-03-10', to: '2027-03-01' }),
      await api.daily({ from: '2027-01-01', to: '2027-04-04' }),
      await api.posts({ ...RANGE, sort: 'caption' }),
      await api.posts({ ...RANGE, pageSize: 101 }),
      await api.overview({ ...RANGE, sort: 'reach' }),
      await api.overview({ ...RANGE, platforms: 'LINKEDIN' }),
    ]) {
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect((await api.daily({ from: '2027-01-01', to: '2027-04-03' })).status).toBe(200);
  });
});

describe('[MET-05] série diária', () => {
  it('[MET-05.1][MET-05.2] dia sem publicação é zero; dia sem foto é lacuna', async () => {
    await seedPublished({
      accountId: ig,
      publishedAt: new Date('2027-03-02T15:00:00Z'),
      metrics: { likes: 3, comments: 2 },
    });
    await accountDay(ig, '2027-03-01', { followers: 900, reach: 50 });
    await accountDay(fb, '2027-03-01', { followers: 100 });
    await accountDay(ig, '2027-03-03', { reach: 70 });
    const body = (await (await as()).daily({ from: '2027-03-01', to: '2027-03-03' }))
      .body as MetricsDailyResponse;
    expect(body.days).toEqual([
      { date: '2027-03-01', posts: 0, engagement: 0, followers: 1000, accountReach: 50, accountViews: null },
      {
        date: '2027-03-02',
        posts: 1,
        engagement: 5,
        followers: null,
        accountReach: null,
        accountViews: null,
      },
      { date: '2027-03-03', posts: 0, engagement: 0, followers: null, accountReach: 70, accountViews: null },
    ]);
  });
});

describe('[MET-06] tabela de posts', () => {
  it('[MET-06.1][MET-03.3] linha com miniatura, legenda curta, link, marco e horário; sem coleta fica sem marco', async () => {
    const caption = `${'a'.repeat(119)}😀resto`;
    const at = new Date('2027-03-10T15:00:00Z');
    const { postId, targetId } = await seedPublished({
      accountId: ig,
      publishedAt: at,
      caption,
      stage: 'T7D',
      metrics: { views: 10, reach: 8, likes: 2, comments: 1, shares: 0, saves: 1 },
    });
    await db.postMedia.create({
      data: { postId, locationId: ids.locationA1, assetId: ids.assetA1, position: 0 },
    });
    const waiting = await seedPublished({
      accountId: fb,
      publishedAt: new Date('2027-03-09T15:00:00Z'),
      metrics: null,
    });

    const body = (await (await as()).posts({ ...RANGE, sort: 'publishedAt', order: 'desc' }))
      .body as MetricsPostsResponse;
    expect(body.items).toHaveLength(2);
    const [item, pending] = body.items;
    expect(item).toMatchObject({
      targetId,
      postId,
      accountId: ig,
      platform: 'INSTAGRAM',
      format: 'PHOTO',
      publishedAt: at.toISOString(),
      captionExcerpt: `${'a'.repeat(119)}😀`,
      permalink: `https://rede.example/p/${postId}`,
      stage: 'T7D',
      collectedAt: new Date(at.getTime() + 24 * HOUR).toISOString(),
      views: 10,
      reach: 8,
      engagement: 4,
      engagementRate: 0.5,
    });
    expect(item!.thumbnail?.url).toMatch(/\/locations\/.+\/assets\//);
    expect(pending).toMatchObject({
      targetId: waiting.targetId,
      stage: null,
      collectedAt: null,
      engagement: null,
      engagementRate: null,
      thumbnail: null,
    });
  });

  it('[MET-06.2] ordena por coluna da lista com nulos por último e pagina', async () => {
    const at = (d: number) => new Date(Date.UTC(2027, 2, d, 15));
    const a = await seedPublished({ accountId: ig, publishedAt: at(2), metrics: { reach: 10 } });
    const b = await seedPublished({ accountId: ig, publishedAt: at(3), metrics: { reach: 30 } });
    const c = await seedPublished({ accountId: ig, publishedAt: at(4), metrics: null });
    const api = await as();
    const asc = (await api.posts({ ...RANGE, sort: 'reach', order: 'asc' })).body as MetricsPostsResponse;
    expect(asc.items.map((i) => i.targetId)).toEqual([a.targetId, b.targetId, c.targetId]);
    const desc = (await api.posts({ ...RANGE, sort: 'reach', order: 'desc' })).body as MetricsPostsResponse;
    expect(desc.items.map((i) => i.targetId)).toEqual([b.targetId, a.targetId, c.targetId]);
    const page2 = (await api.posts({ ...RANGE, sort: 'reach', order: 'desc', page: 2, pageSize: 2 }))
      .body as MetricsPostsResponse;
    expect(page2.items.map((i) => i.targetId)).toEqual([c.targetId]);
    expect(page2.total).toBe(3);
  });
});

describe('[MET-03] frescor', () => {
  it('[MET-03.1][MET-03.2] mais antiga entre as contas filtradas e alerta por conta', async () => {
    const now = Date.now();
    const stale = await newAccount(ids.locationA1, 'INSTAGRAM', { name: 'Parada' });
    const reauth = await newAccount(ids.locationA1, 'FACEBOOK', {
      name: 'Reconectar',
      status: 'NEEDS_REAUTH',
    });
    const gone = await newAccount(ids.locationA1, 'FACEBOOK', {
      name: 'Desconectada',
      status: 'DISCONNECTED',
    });
    const sync = (
      accountId: string,
      lastSuccessAt: Date | null,
      lastError?: 'PERMISSION_MISSING' | 'RATE_LIMITED',
    ) =>
      db.metricSync.create({
        data: {
          accountId,
          locationId: ids.locationA1,
          lastSuccessAt,
          nextRunAt: new Date(now + HOUR),
          lastError: lastError ?? null,
        },
      });
    await sync(ig, new Date(now - 2 * HOUR), 'PERMISSION_MISSING');
    await sync(fb, new Date(now - 5 * HOUR), 'RATE_LIMITED');
    await sync(stale, new Date(now - 27 * HOUR));
    await sync(gone, new Date(now - 100 * HOUR));

    const api = await as();
    const body = (await api.overview()).body as MetricsOverviewResponse;
    const alerts = Object.fromEntries(body.freshness.accounts.map((a) => [a.accountId, a.alert]));
    expect(alerts).toEqual({
      [ig]: 'PERMISSION_MISSING',
      [fb]: 'RATE_LIMITED',
      [stale]: 'STALE',
      [reauth]: 'NEEDS_REAUTH',
    });
    expect(body.freshness.oldestSuccessAt).toBe(new Date(now - 27 * HOUR).toISOString());

    // Só as contas do filtro; a desconectada aparece quando pedida pelo id.
    const only = (await api.overview({ ...RANGE, accountIds: `${fb},${gone}` }))
      .body as MetricsOverviewResponse;
    // Ordem por nome: "Conta FACEBOOK" antes de "Desconectada".
    expect(only.freshness.accounts.map((a) => [a.accountId, a.alert])).toEqual([
      [fb, 'RATE_LIMITED'],
      [gone, 'DISCONNECTED'],
    ]);
    expect(only.freshness.oldestSuccessAt).toBe(new Date(now - 5 * HOUR).toISOString());
  });
});

describe('[MET-08] acesso, isolamento e limites', () => {
  it('[MET-08.1] VIEWER lê as três rotas; usuário sem a sub-conta recebe 404', async () => {
    const api = await as('VIEWER');
    expect((await api.overview()).status).toBe(200);
    expect((await api.daily()).status).toBe(200);
    expect((await api.posts()).status).toBe(200);
    const other = await as('VIEWER', ids.locationB1);
    for (const res of [await other.overview(), await other.daily(), await other.posts()]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('LOCATION_NOT_FOUND');
    }
  });

  it('[MET-08.2] A não vê métricas de B; conta de B no filtro → 404 SOCIAL_ACCOUNT_NOT_FOUND', async () => {
    const igB = await newAccount(ids.locationB1, 'INSTAGRAM');
    await seedPublished({
      accountId: igB,
      platform: 'INSTAGRAM',
      publishedAt: new Date('2027-03-10T15:00:00Z'),
      metrics: { likes: 99, reach: 999 },
      locationId: ids.locationB1,
    });
    await db.accountMetricsDaily.create({
      data: {
        accountId: igB,
        locationId: ids.locationB1,
        date: new Date('2027-03-10'),
        followers: 5000,
        collectedAt: new Date(),
      },
    });
    const api = await as();
    const overview = (await api.overview()).body as MetricsOverviewResponse;
    expect(overview.kpis.posts.value).toBe(0);
    expect(overview.kpis.followers.value).toBeNull();
    expect(overview.freshness.accounts.map((a) => a.accountId)).not.toContain(igB);
    expect(((await api.posts()).body as MetricsPostsResponse).items).toEqual([]);
    const daily = (await api.daily({ from: '2027-03-10', to: '2027-03-10' })).body as MetricsDailyResponse;
    expect(daily.days[0]).toMatchObject({ posts: 0, followers: null });

    for (const res of [
      await api.overview({ ...RANGE, accountIds: igB }),
      await api.daily({ ...RANGE, accountIds: `${ig},${igB}` }),
      await api.posts({ ...RANGE, accountIds: igB }),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('SOCIAL_ACCOUNT_NOT_FOUND');
    }
  });

  it('[MET-08.3] metrics_read: a 121ª leitura no minuto → 429 RATE_LIMITED com Retry-After', async () => {
    const api = await as();
    for (let i = 0; i < 120; i++)
      expect((await api.overview({ from: '2027-03-01', to: '2027-03-01' })).status).toBe(200);
    const res = await api.posts({ from: '2027-03-01', to: '2027-03-01' });
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('[MET-NF1] volume', () => {
  it('[MET-NF1] 93 dias, 10 contas e 1.000 destinos: cada rota abaixo de 500 ms', async () => {
    const accounts = [ig, fb];
    for (let i = 0; i < 8; i++)
      accounts.push(await newAccount(ids.locationA1, i % 2 ? 'FACEBOOK' : 'INSTAGRAM'));
    const platformOf = new Map(
      (await db.socialAccount.findMany({ where: { id: { in: accounts } } })).map((a) => [a.id, a.platform]),
    );
    const start = Date.UTC(2027, 0, 1, 12);
    const postIds = Array.from({ length: 1000 }, () => randomUUID());
    const targetIds = Array.from({ length: 1000 }, () => randomUUID());
    await db.post.createMany({
      data: postIds.map((id, i) => ({
        id,
        locationId: ids.locationA1,
        caption: `Post ${i}`,
        createdBy: userId,
      })),
    });
    await db.postTarget.createMany({
      data: targetIds.map((id, i) => {
        const accountId = accounts[i % accounts.length]!;
        const at = new Date(start + (i % 93) * 24 * HOUR + (i % 10) * HOUR);
        return {
          id,
          postId: postIds[i]!,
          locationId: ids.locationA1,
          accountId,
          platform: platformOf.get(accountId)!,
          format: 'PHOTO' as const,
          status: 'PUBLISHED' as const,
          runAt: at,
          publishedAt: at,
        };
      }),
    });
    await db.postMetric.createMany({
      data: targetIds.map((targetId, i) => ({
        targetId,
        locationId: ids.locationA1,
        stage: 'T7D' as const,
        collectedAt: new Date(),
        views: i * 3,
        reach: i * 2,
        likes: i % 50,
        comments: i % 7,
        shares: i % 5,
        saves: i % 3,
      })),
    });
    await db.accountMetricsDaily.createMany({
      data: accounts.flatMap((accountId) =>
        Array.from({ length: 93 }, (_, d) => ({
          accountId,
          locationId: ids.locationA1,
          date: new Date(start + d * 24 * HOUR),
          followers: 1000 + d,
          reach: 100,
          collectedAt: new Date(),
        })),
      ),
    });
    // Estatísticas como em produção (autovacuum): sem elas, depois do TRUNCATE dos testes
    // anteriores o planejador pode estimar 1 linha e varrer `posts` inteira para cada destino.
    await db.$executeRaw`ANALYZE posts, post_targets, post_metrics, account_metrics_daily`;
    const api = await as();
    const query = { from: '2027-01-01', to: '2027-04-03' };
    const timed = async (call: () => Promise<{ status: number }>) => {
      const times: number[] = [];
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        expect((await call()).status).toBe(200);
        times.push(performance.now() - t0);
      }
      return Math.min(...times);
    };
    expect(await timed(() => api.overview(query))).toBeLessThan(500);
    expect(await timed(() => api.daily(query))).toBeLessThan(500);
    expect(await timed(() => api.posts({ ...query, sort: 'engagement', pageSize: 100 }))).toBeLessThan(500);
    const body = (await api.overview(query)).body as MetricsOverviewResponse;
    expect(body.kpis.posts.value).toBe(1000);
  });
});

describe('[MTY] TikTok e YouTube nas estatísticas (spec 10)', () => {
  it('[MTY-01.4][MTY-03.2] destino encerrado sem coleta vem com done e sem marco; taxa pelas visualizações sem alcance', async () => {
    const tt = await newAccount(ids.locationA1, 'TIKTOK');
    const yt = await newAccount(ids.locationA1, 'YOUTUBE');
    const privado = await seedPublished({
      accountId: tt,
      platform: 'TIKTOK',
      publishedAt: new Date('2027-03-10T15:00:00Z'),
      metrics: {},
      stage: null,
      done: true,
    });
    const aguardando = await seedPublished({
      accountId: yt,
      platform: 'YOUTUBE',
      publishedAt: new Date('2027-03-09T15:00:00Z'),
      metrics: null,
    });
    const video = await seedPublished({
      accountId: yt,
      platform: 'YOUTUBE',
      publishedAt: new Date('2027-03-08T15:00:00Z'),
      metrics: { views: 400, likes: 30, comments: 10 },
    });
    const body = (await (await as()).posts({ ...RANGE, platforms: 'TIKTOK,YOUTUBE' }))
      .body as MetricsPostsResponse;
    const byId = new Map(body.items.map((i) => [i.targetId, i]));
    expect(byId.get(privado.targetId)).toMatchObject({ platform: 'TIKTOK', stage: null, done: true });
    expect(byId.get(aguardando.targetId)).toMatchObject({ platform: 'YOUTUBE', stage: null, done: false });
    expect(byId.get(video.targetId)).toMatchObject({
      stage: 'T24H',
      done: false,
      reach: null,
      shares: null,
      views: 400,
      engagement: 40,
      engagementRate: 0.1,
    });
    expect(body.totals).toMatchObject({
      posts: 3,
      reach: null,
      views: 400,
      engagement: 40,
      engagementRate: 0.1,
    });
  });

  it('[MTY-03.4] frescor e alertas consideram as contas TikTok e YouTube filtradas', async () => {
    const now = Date.now();
    const tt = await newAccount(ids.locationA1, 'TIKTOK');
    const yt = await newAccount(ids.locationA1, 'YOUTUBE');
    const sync = (accountId: string, lastSuccessAt: Date, lastError: 'PERMISSION_MISSING' | null) =>
      db.metricSync.create({
        data: {
          accountId,
          locationId: ids.locationA1,
          lastSuccessAt,
          nextRunAt: new Date(now + HOUR),
          lastError,
        },
      });
    await sync(tt, new Date(now - 30 * HOUR), null);
    await sync(yt, new Date(now - 2 * HOUR), 'PERMISSION_MISSING');
    await sync(ig, new Date(now - HOUR), null);

    const api = await as();
    const body = (await api.overview({ ...RANGE, platforms: 'TIKTOK,YOUTUBE' }))
      .body as MetricsOverviewResponse;
    expect(Object.fromEntries(body.freshness.accounts.map((a) => [a.accountId, a.alert]))).toEqual({
      [tt]: 'STALE',
      [yt]: 'PERMISSION_MISSING',
    });
    expect(body.freshness.oldestSuccessAt).toBe(new Date(now - 30 * HOUR).toISOString());
    // Sem filtro, as quatro redes entram.
    const all = (await api.overview()).body as MetricsOverviewResponse;
    expect(all.freshness.accounts.map((a) => a.accountId)).toEqual(expect.arrayContaining([ig, fb, tt, yt]));
  });

  it('[MTY-04.1] A não vê TikTok/YouTube de B com platforms=TIKTOK,YOUTUBE; conta de B no filtro → 404', async () => {
    const ttB = await newAccount(ids.locationB1, 'TIKTOK');
    const ytB = await newAccount(ids.locationB1, 'YOUTUBE');
    for (const [accountId, platform] of [
      [ttB, 'TIKTOK'],
      [ytB, 'YOUTUBE'],
    ] as const) {
      await seedPublished({
        accountId,
        platform,
        publishedAt: new Date('2027-03-10T15:00:00Z'),
        metrics: { views: 999, likes: 99 },
        locationId: ids.locationB1,
      });
    }
    const api = await as();
    const q = { ...RANGE, platforms: 'TIKTOK,YOUTUBE' };
    const overview = (await api.overview(q)).body as MetricsOverviewResponse;
    expect(overview.kpis.posts.value).toBe(0);
    expect(overview.freshness.accounts).toEqual([]);
    expect(((await api.posts(q)).body as MetricsPostsResponse).items).toEqual([]);
    const daily = (await api.daily(q)).body as MetricsDailyResponse;
    expect(daily.days.every((d) => d.posts === 0 && d.followers === null)).toBe(true);
    for (const res of [
      await api.overview({ ...q, accountIds: ttB }),
      await api.daily({ ...q, accountIds: ytB }),
      await api.posts({ ...q, accountIds: `${ttB},${ytB}` }),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('SOCIAL_ACCOUNT_NOT_FOUND');
    }
  });
});
