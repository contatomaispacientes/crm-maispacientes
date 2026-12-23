/**
 * Estatísticas por categoria, tag e origem (spec 12, tarefa 4), com Postgres e RLS reais: filtros na
 * base dos KPIs, `metrics/breakdown` nas quatro dimensões (soma = KPIs, tags com sobreposição),
 * categoria/tags/origem na tabela e no CSV, tabela do PDF mensal, isolamento, 429 e volume.
 * Categorias e tags são criadas direto no banco (as rotas de labels são da tarefa 3).
 */
import { randomUUID } from 'node:crypto';
import {
  type BreakdownDimension,
  type CategoryColor,
  type MetricsBreakdownResponse,
  type MetricsDailyResponse,
  type MetricsOverviewResponse,
  type MetricsPostItem,
  type MetricsPostsResponse,
  type MetricTotals,
  type PostFormat,
  type PostOrigin,
  postOriginOf,
} from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { PrismaClient, SocialPlatform } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { addMonths, currentMonth } from '../../src/modules/reports/report-month';
import { CATEGORIES_TITLE } from '../../src/modules/reports/monthly-report.pdf';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { pdfText } from '../pdf-text';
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
type Query = Record<string, string | number>;

function tokenOf(sub: string, agencyId: string) {
  return new JwtService().sign(
    { sub, agencyId, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
}

async function as(role: 'MANAGER' | 'VIEWER' = 'VIEWER', locationId = ids.locationA1) {
  await db.locationUser.updateMany({ where: { userId, locationId: ids.locationA1 }, data: { role } });
  const token = tokenOf(userId, ids.agencyA);
  const base = `/api/v1/locations/${locationId}`;
  const get = (path: string, query: Query) =>
    request(app.getHttpServer()).get(`${base}${path}`).set('Authorization', `Bearer ${token}`).query(query);
  const binary = (path: string, query: Query) =>
    get(path, query)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
  return {
    overview: (q: Query = RANGE) => get('/metrics/overview', q),
    daily: (q: Query = RANGE) => get('/metrics/daily', q),
    posts: (q: Query = RANGE) => get('/metrics/posts', q),
    breakdown: (dimension: BreakdownDimension, q: Query = RANGE) =>
      get('/metrics/breakdown', { ...q, dimension }),
    csv: (q: Query = RANGE) => binary('/metrics/posts.csv', q),
    pdf: (month: string) => binary('/reports/monthly', { month }),
  };
}

async function newAccount(locationId: string, platform: SocialPlatform) {
  const account = await db.socialAccount.create({
    data: {
      locationId,
      platform,
      authProvider: platform === 'FACEBOOK' || platform === 'INSTAGRAM' ? 'META_FACEBOOK' : 'TIKTOK',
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

async function newCategory(name: string, color: CategoryColor = 'BLUE', locationId = ids.locationA1) {
  const createdBy = locationId === ids.locationB1 ? userB : userId;
  const c = await db.postCategory.create({
    data: { locationId, name, nameKey: name.toLowerCase(), color, createdBy },
  });
  return c.id;
}

async function newTag(name: string, locationId = ids.locationA1) {
  const t = await db.postTag.create({ data: { locationId, name, nameKey: name.toLowerCase() } });
  return t.id;
}

/** Origem ligada a uma fila, série ou importação reais da sub-conta (FKs compostas). */
async function originColumns(origin: PostOrigin, locationId = ids.locationA1) {
  const createdBy = locationId === ids.locationB1 ? userB : userId;
  if (origin === 'QUEUE') {
    const q = await db.contentQueue.create({
      data: { locationId, name: `Fila ${randomUUID().slice(0, 8)}`, slots: [600], createdBy },
    });
    return { queueId: q.id };
  }
  if (origin === 'RECURRING') {
    const template = await db.post.create({
      data: { locationId, caption: 'Modelo', createdBy, isSeriesTemplate: true },
    });
    const s = await db.postSeries.create({
      data: {
        locationId,
        templatePostId: template.id,
        weekdays: [1],
        minuteOfDay: 600,
        startsOn: new Date('2027-03-01'),
        materializedUntil: new Date('2027-03-01'),
        createdBy,
      },
    });
    return { seriesId: s.id };
  }
  if (origin === 'CSV') {
    const i = await db.postImport.create({
      data: {
        locationId,
        fileName: 'posts.csv',
        mode: 'DRAFTS',
        rowCount: 1,
        createdCount: 1,
        scheduledCount: 0,
        createdBy,
      },
    });
    return { importId: i.id };
  }
  return {};
}

type Metrics = Partial<Record<'views' | 'reach' | 'likes' | 'comments' | 'shares' | 'saves', number | null>>;

interface SeedPublished {
  accountId: string;
  publishedAt?: Date;
  metrics?: Metrics | null;
  categoryId?: string | null;
  tagIds?: string[];
  origin?: { queueId?: string; seriesId?: string; importId?: string };
  format?: PostFormat;
  caption?: string;
  locationId?: string;
  /** Segundo destino do mesmo post (conta outra). */
  alsoOn?: string;
}

/** Post publicado direto no banco, com marcação e o último valor coletado. */
async function seedPublished(s: SeedPublished) {
  const locationId = s.locationId ?? ids.locationA1;
  const createdBy = locationId === ids.locationB1 ? userB : userId;
  const publishedAt = s.publishedAt ?? new Date('2027-03-10T15:00:00Z');
  const post = await db.post.create({
    data: {
      locationId,
      caption: s.caption ?? 'Legenda',
      createdBy,
      categoryId: s.categoryId ?? null,
      ...s.origin,
    },
  });
  if (s.tagIds?.length) {
    await db.postTagLink.createMany({
      data: s.tagIds.map((tagId) => ({ postId: post.id, tagId, locationId })),
    });
  }
  const targetIds: string[] = [];
  for (const accountId of [s.accountId, ...(s.alsoOn ? [s.alsoOn] : [])]) {
    const target = await db.postTarget.create({
      data: {
        postId: post.id,
        locationId,
        accountId,
        platform: accountId === fb ? 'FACEBOOK' : 'INSTAGRAM',
        format: s.format ?? 'PHOTO',
        status: 'PUBLISHED',
        runAt: publishedAt,
        publishedAt,
        externalId: randomUUID(),
      },
    });
    targetIds.push(target.id);
    if (s.metrics !== null) {
      const m = s.metrics ?? {};
      await db.postMetric.create({
        data: {
          targetId: target.id,
          locationId,
          stage: 'T24H',
          collectedAt: new Date(publishedAt.getTime() + 24 * HOUR),
          views: m.views ?? null,
          reach: m.reach ?? null,
          likes: m.likes ?? null,
          comments: m.comments ?? null,
          shares: m.shares ?? null,
          saves: m.saves ?? null,
        },
      });
    }
  }
  return { postId: post.id, targetIds };
}

/** Gerador determinístico (os casos se repetem a cada execução). */
function rng(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

const sum = (groups: MetricsBreakdownResponse['groups'], key: 'posts' | 'engagement') =>
  groups.reduce((acc, g) => acc + (g.totals[key] ?? 0), 0);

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

describe('[CAT-05.1] filtros de categoria, tag e origem', () => {
  it('[CAT-05.1] categoria (com "Sem categoria"), tags (qualquer uma) e origem valem para KPIs, série diária e tabela; a série da conta não muda', async () => {
    const dica = await newCategory('Dica de saúde', 'GREEN');
    const inst = await newCategory('Institucional', 'RED');
    const cardio = await newTag('cardiologia');
    const verao = await newTag('verão');
    const outra = await newTag('outra');
    const csv = await originColumns('CSV');
    const queue = await originColumns('QUEUE');
    const a = await seedPublished({
      accountId: ig,
      categoryId: dica,
      tagIds: [cardio],
      metrics: { likes: 10 },
    });
    const b = await seedPublished({
      accountId: fb,
      categoryId: inst,
      tagIds: [verao, outra],
      origin: csv,
      metrics: { likes: 20 },
    });
    const c = await seedPublished({ accountId: ig, origin: queue, metrics: { likes: 40 } });
    await db.accountMetricsDaily.create({
      data: {
        accountId: ig,
        locationId: ids.locationA1,
        date: new Date('2027-03-10'),
        reach: 777,
        collectedAt: new Date(),
      },
    });
    const api = await as();
    const postIdsOf = async (q: Query) =>
      ((await api.posts(q)).body as MetricsPostsResponse).items.map((i) => i.postId).sort();
    const cases: Array<[Query, string[]]> = [
      [{ ...RANGE, categoryIds: dica }, [a.postId]],
      [{ ...RANGE, categoryIds: 'NONE' }, [c.postId]],
      [{ ...RANGE, categoryIds: `${inst},NONE` }, [b.postId, c.postId]],
      [{ ...RANGE, tagIds: `${cardio},${verao}` }, [a.postId, b.postId]],
      [{ ...RANGE, tagIds: outra }, [b.postId]],
      [{ ...RANGE, origins: 'COMPOSER' }, [a.postId]],
      [{ ...RANGE, origins: 'CSV,QUEUE' }, [b.postId, c.postId]],
      [{ ...RANGE, origins: 'RECURRING' }, []],
      [{ ...RANGE, categoryIds: `${dica},${inst}`, origins: 'CSV' }, [b.postId]],
    ];
    for (const [query, expected] of cases) {
      expect(await postIdsOf(query), JSON.stringify(query)).toEqual([...expected].sort());
      const overview = (await api.overview(query)).body as MetricsOverviewResponse;
      expect(overview.kpis.posts.value).toBe(expected.length);
    }
    const daily = (await api.daily({ from: '2027-03-10', to: '2027-03-10', categoryIds: dica }))
      .body as MetricsDailyResponse;
    expect(daily.days[0]).toMatchObject({ posts: 1, engagement: 10, accountReach: 777 });
    const none = (await api.daily({ from: '2027-03-10', to: '2027-03-10', origins: 'RECURRING' }))
      .body as MetricsDailyResponse;
    expect(none.days[0]).toMatchObject({ posts: 0, engagement: 0, accountReach: 777 });
  });

  it('[CAT-05.1] filtro inválido (origem fora da lista, id repetido, chave errada) → 400', async () => {
    const api = await as();
    const dica = await newCategory('Dica');
    for (const q of [
      { ...RANGE, origins: 'OUTRA' },
      { ...RANGE, categoryIds: `${dica},${dica}` },
      { ...RANGE, tagIds: 'NONE' },
      { ...RANGE, categoryIds: 'nao-e-uuid' },
    ]) {
      expect((await api.overview(q)).status, JSON.stringify(q)).toBe(400);
    }
    expect((await api.breakdown('CATEGORY' as BreakdownDimension, { ...RANGE, sort: 'x' })).status).toBe(400);
    const bad = await (await as()).posts({ ...RANGE, dimension: 'CATEGORY' });
    expect(bad.status).toBe(400);
    const wrong = await request(app.getHttpServer())
      .get(`/api/v1/locations/${ids.locationA1}/metrics/breakdown`)
      .set('Authorization', `Bearer ${tokenOf(userId, ids.agencyA)}`)
      .query({ ...RANGE, dimension: 'ACCOUNT' });
    expect(wrong.status).toBe(400);
  });
});

describe('[CAT-03.6][CAT-05.4] categoria, tags e origem na tabela e no CSV', () => {
  it('[CAT-03.6][CAT-05.4] item da tabela traz categoria, tags por nome e a origem na precedência Fila > Recorrente > CSV > Composer', async () => {
    const dica = await newCategory('Dica de saúde', 'TEAL');
    const zeta = await newTag('zeta');
    const alfa = await newTag('alfa');
    const queue = await originColumns('QUEUE');
    const series = await originColumns('RECURRING');
    const imp = await originColumns('CSV');
    const posts = {
      QUEUE: await seedPublished({ accountId: ig, origin: { ...queue, ...series, ...imp }, caption: 'q' }),
      RECURRING: await seedPublished({ accountId: ig, origin: { ...series, ...imp }, caption: 'r' }),
      CSV: await seedPublished({
        accountId: ig,
        origin: imp,
        categoryId: dica,
        tagIds: [zeta, alfa],
        caption: 'c',
      }),
      COMPOSER: await seedPublished({ accountId: ig, caption: 'p' }),
    };
    const items = ((await (await as()).posts()).body as MetricsPostsResponse).items;
    const byPost = new Map(items.map((i) => [i.postId, i]));
    for (const [origin, { postId }] of Object.entries(posts)) {
      expect(byPost.get(postId)!.origin, origin).toBe(origin);
    }
    // A mesma regra do shared.
    const rows = await db.post.findMany({ where: { id: { in: Object.values(posts).map((p) => p.postId) } } });
    for (const row of rows) expect(postOriginOf(row)).toBe(byPost.get(row.id)!.origin);

    const marked = byPost.get(posts.CSV.postId) as MetricsPostItem;
    expect(marked.category).toEqual({ id: dica, name: 'Dica de saúde', color: 'TEAL' });
    expect(marked.tags).toEqual([
      { id: alfa, name: 'alfa' },
      { id: zeta, name: 'zeta' },
    ]);
    expect(byPost.get(posts.COMPOSER.postId)).toMatchObject({ category: null, tags: [] });
  });

  it('[CAT-05.4] CSV exportado com as colunas Categoria, Tags e Origem e os mesmos filtros', async () => {
    const dica = await newCategory('Dica de saúde');
    const cardio = await newTag('cardiologia');
    const verao = await newTag('verão');
    const queue = await originColumns('QUEUE');
    await seedPublished({ accountId: ig, categoryId: dica, tagIds: [verao, cardio], metrics: { likes: 3 } });
    await seedPublished({ accountId: fb, origin: queue, metrics: { likes: 1 } });
    const api = await as();
    const res = await api.csv({ ...RANGE, sort: 'engagement', order: 'desc' });
    expect(res.status).toBe(200);
    const lines = (res.body as Buffer).toString('utf8').split('\r\n').filter(Boolean);
    expect(lines[0]!.split(';').slice(-4, -1)).toEqual(['Categoria', 'Tags', 'Origem']);
    expect(lines[1]!.split(';').slice(-4, -1)).toEqual(['Dica de saúde', 'cardiologia | verão', 'Composer']);
    expect(lines[2]!.split(';').slice(-4, -1)).toEqual(['', '', 'Fila']);

    const filtered = await api.csv({ ...RANGE, origins: 'QUEUE' });
    const rows = (filtered.body as Buffer).toString('utf8').split('\r\n').filter(Boolean);
    expect(rows).toHaveLength(2);
    expect(rows[1]!.endsWith(';Fila;')).toBe(true);
  });
});

describe('[CAT-05.2][CAT-05.3] desempenho por categoria, tag, origem e formato', () => {
  it('[CAT-05.2] grupos com posts, engajamento e taxa, por taxa; "Sem categoria" e "Sem tag"; cor só na categoria', async () => {
    const dica = await newCategory('Dica de saúde', 'GREEN');
    const inst = await newCategory('Institucional', 'RED');
    const cardio = await newTag('cardiologia');
    const verao = await newTag('verão');
    // Dica: 30/1000 = 3%; Institucional: 50/500 = 10%; sem categoria: 5/1000 = 0,5%.
    await seedPublished({
      accountId: ig,
      categoryId: dica,
      tagIds: [cardio, verao],
      metrics: { reach: 1000, likes: 30 },
    });
    await seedPublished({
      accountId: ig,
      categoryId: inst,
      tagIds: [verao],
      metrics: { reach: 500, likes: 50 },
    });
    await seedPublished({ accountId: fb, metrics: { reach: 1000, likes: 5 }, format: 'VIDEO' });
    const api = await as();

    const byCategory = (await api.breakdown('CATEGORY')).body as MetricsBreakdownResponse;
    expect(byCategory.dimension).toBe('CATEGORY');
    expect(byCategory.overlapping).toBe(false);
    expect(byCategory.groups.map((g) => [g.key, g.label, g.color ?? null, g.totals.posts])).toEqual([
      [inst, 'Institucional', 'RED', 1],
      [dica, 'Dica de saúde', 'GREEN', 1],
      [null, 'Sem categoria', null, 1],
    ]);
    expect(byCategory.groups[0]!.totals).toMatchObject({ engagement: 50, engagementRate: 0.1 });

    const byTag = (await api.breakdown('TAG')).body as MetricsBreakdownResponse;
    expect(byTag.overlapping).toBe(true);
    expect(byTag.groups.map((g) => [g.key, g.label, g.totals.posts, g.totals.engagement])).toEqual([
      [verao, 'verão', 2, 80],
      [cardio, 'cardiologia', 1, 30],
      [null, 'Sem tag', 1, 5],
    ]);
    expect(byTag.groups.every((g) => g.color === undefined)).toBe(true);
    expect(byTag.total.posts).toBe(3);

    const byOrigin = (await api.breakdown('ORIGIN')).body as MetricsBreakdownResponse;
    expect(byOrigin.groups.map((g) => [g.key, g.label, g.totals.posts])).toEqual([
      ['COMPOSER', 'Composer', 3],
    ]);

    const byFormat = (await api.breakdown('FORMAT')).body as MetricsBreakdownResponse;
    expect(byFormat.groups.map((g) => [g.key, g.label, g.totals.posts])).toEqual([
      ['PHOTO', 'Foto', 2],
      ['VIDEO', 'Vídeo', 1],
    ]);
  });

  it('[CAT-05.3] soma dos grupos de categoria, origem e formato = KPIs do mesmo filtro; tag cobre todos e passa do total', async () => {
    const random = rng(7);
    const categories = [
      await newCategory('A', 'BLUE'),
      await newCategory('B', 'AMBER'),
      await newCategory('C', 'PURPLE'),
    ];
    const tags = [await newTag('t1'), await newTag('t2'), await newTag('t3'), await newTag('t4')];
    const origins = [
      {},
      await originColumns('CSV'),
      await originColumns('QUEUE'),
      await originColumns('RECURRING'),
    ];
    const formats: PostFormat[] = ['PHOTO', 'CAROUSEL', 'REEL', 'VIDEO'];
    const pick = (n: number) => (random() < 0.2 ? null : Math.floor(random() * n));
    for (let i = 0; i < 40; i++) {
      await seedPublished({
        accountId: i % 2 ? ig : fb,
        alsoOn: random() < 0.2 ? (i % 2 ? fb : ig) : undefined,
        publishedAt: new Date(Date.UTC(2027, 1, 26) + Math.floor(random() * 38 * 24) * HOUR),
        categoryId: random() < 0.25 ? null : categories[Math.floor(random() * 3)]!,
        tagIds: tags.filter(() => random() < 0.35),
        origin: origins[Math.floor(random() * origins.length)]!,
        format: formats[Math.floor(random() * formats.length)]!,
        metrics:
          random() < 0.15
            ? null
            : {
                views: pick(3000),
                reach: random() < 0.1 ? 0 : pick(2000),
                likes: pick(200),
                comments: pick(30),
                saves: pick(10),
              },
      });
    }
    const api = await as();
    const filters: Query[] = [
      RANGE,
      { from: '2027-03-05', to: '2027-03-20' },
      { ...RANGE, platforms: 'INSTAGRAM' },
      { ...RANGE, categoryIds: `${categories[0]},NONE` },
      { ...RANGE, tagIds: `${tags[1]},${tags[2]}` },
      { ...RANGE, origins: 'CSV,COMPOSER' },
      {
        ...RANGE,
        accountIds: fb,
        origins: 'QUEUE,RECURRING',
        categoryIds: `${categories[1]},${categories[2]}`,
      },
    ];
    const close = (a: number | null, b: number | null) =>
      a === null || b === null ? expect(a).toBe(b) : expect(a).toBeCloseTo(b, 9);
    for (const filter of filters) {
      const kpis = ((await api.overview(filter)).body as MetricsOverviewResponse).kpis;
      const table = ((await api.posts(filter)).body as MetricsPostsResponse).totals;
      expect(kpis.posts.value).toBe(table.posts);
      for (const dimension of ['CATEGORY', 'ORIGIN', 'FORMAT'] as const) {
        const res = await api.breakdown(dimension, filter);
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        const body = res.body as MetricsBreakdownResponse;
        const label = `${dimension} ${JSON.stringify(filter)}`;
        expect(body.overlapping, label).toBe(false);
        expect(body.total, label).toEqual(table as MetricTotals);
        expect(sum(body.groups, 'posts'), label).toBe(kpis.posts.value);
        close(sum(body.groups, 'engagement'), kpis.engagement.value ?? 0);
        expect(new Set(body.groups.map((g) => g.key)).size, label).toBe(body.groups.length);
        // Ordenados por taxa, nulas por último.
        const rates = body.groups.map((g) => g.totals.engagementRate);
        const nonNull = rates.filter((r): r is number => r !== null);
        expect(nonNull, label).toEqual([...nonNull].sort((x, y) => y - x));
        expect(
          rates.slice(nonNull.length).every((r) => r === null),
          label,
        ).toBe(true);
      }
      const byTag = (await api.breakdown('TAG', filter)).body as MetricsBreakdownResponse;
      expect(byTag.overlapping).toBe(true);
      expect(byTag.total).toEqual(table as MetricTotals);
      expect(sum(byTag.groups, 'posts')).toBeGreaterThanOrEqual(table.posts);
    }
  });
});

describe('[CAT-05.5] PDF mensal', () => {
  it('[CAT-05.5] "Desempenho por categoria" só no mês com post publicado com categoria', async () => {
    const SP = 'America/Sao_Paulo';
    const month = addMonths(currentMonth(new Date(), SP), -1);
    const at = new Date(`${month}-10T15:00:00Z`);
    const api = await as();
    await seedPublished({ accountId: ig, publishedAt: at, metrics: { reach: 100, likes: 4 } });
    const without = await api.pdf(month);
    expect(without.status).toBe(200);
    expect(pdfText(without.body as Buffer)).not.toContain(CATEGORIES_TITLE);

    const dica = await newCategory('Dica de saúde', 'GREEN');
    await seedPublished({
      accountId: ig,
      publishedAt: at,
      categoryId: dica,
      metrics: { reach: 100, likes: 9 },
    });
    const text = pdfText((await api.pdf(month)).body as Buffer);
    expect(text).toContain(CATEGORIES_TITLE);
    expect(text).toContain('Dica de saúde');
    expect(text).toContain('9,0%');
    expect(text.lastIndexOf('Sem categoria')).toBeGreaterThan(text.indexOf('Dica de saúde'));
  });
});

describe('[CAT-06] acesso, isolamento e limites', () => {
  it('[CAT-06.2] A não vê B; categoria ou tag de B no filtro → 404; sub-conta de B → 404', async () => {
    const igB = await newAccount(ids.locationB1, 'INSTAGRAM');
    const catB = await newCategory('De B', 'RED', ids.locationB1);
    const tagB = await newTag('de-b', ids.locationB1);
    await seedPublished({
      accountId: igB,
      locationId: ids.locationB1,
      categoryId: catB,
      tagIds: [tagB],
      metrics: { likes: 99, reach: 999 },
    });
    const catA = await newCategory('De A');
    const api = await as();
    for (const dimension of ['CATEGORY', 'TAG', 'ORIGIN', 'FORMAT'] as const) {
      const body = (await api.breakdown(dimension)).body as MetricsBreakdownResponse;
      expect(body.groups, dimension).toEqual([]);
      expect(body.total.posts).toBe(0);
    }
    for (const res of [
      await api.overview({ ...RANGE, categoryIds: catB }),
      await api.posts({ ...RANGE, categoryIds: `${catA},${catB}` }),
      await api.breakdown('CATEGORY', { ...RANGE, categoryIds: catB }),
      await api.csv({ ...RANGE, categoryIds: catB }),
    ]) {
      expect(res.status).toBe(404);
      const body = Buffer.isBuffer(res.body) ? JSON.parse(res.body.toString('utf8')) : res.body;
      expect(body.error.code).toBe('CATEGORY_NOT_FOUND');
    }
    for (const res of [
      await api.daily({ ...RANGE, tagIds: tagB }),
      await api.breakdown('TAG', { ...RANGE, tagIds: tagB }),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('TAG_NOT_FOUND');
    }
    const other = await as('VIEWER', ids.locationB1);
    const res = await other.breakdown('CATEGORY');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('LOCATION_NOT_FOUND');
  });

  it('[CAT-06.3] breakdown usa metrics_read: a 121ª leitura no minuto → 429 RATE_LIMITED com Retry-After', async () => {
    const api = await as();
    const day = { from: '2027-03-01', to: '2027-03-01' };
    for (let i = 0; i < 120; i++) expect((await api.breakdown('ORIGIN', day)).status).toBe(200);
    const res = await api.breakdown('FORMAT', day);
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('[CAT-NF1][CAT-NF2] volume', () => {
  it('[CAT-NF1][CAT-NF2] 5.000 destinos, 50 categorias e 500 tags: "Desempenho por" abaixo de 500 ms; filtros sem piorar as Estatísticas além de 20%', async () => {
    const categoryIds = Array.from({ length: 50 }, () => randomUUID());
    await db.postCategory.createMany({
      data: categoryIds.map((id, i) => ({
        id,
        locationId: ids.locationA1,
        name: `Categoria ${i}`,
        nameKey: `categoria ${i}`,
        color: 'BLUE' as const,
        createdBy: userId,
      })),
    });
    const tagIds = Array.from({ length: 500 }, () => randomUUID());
    await db.postTag.createMany({
      data: tagIds.map((id, i) => ({
        id,
        locationId: ids.locationA1,
        name: `tag-${i}`,
        nameKey: `tag-${i}`,
      })),
    });
    const origins = [
      {},
      await originColumns('CSV'),
      await originColumns('QUEUE'),
      await originColumns('RECURRING'),
    ];
    const accounts = [ig, fb];
    const start = Date.UTC(2027, 0, 1, 12);
    const postIds = Array.from({ length: 5000 }, () => randomUUID());
    const targetIds = Array.from({ length: 5000 }, () => randomUUID());
    await db.post.createMany({
      data: postIds.map((id, i) => ({
        id,
        locationId: ids.locationA1,
        caption: `Post ${i}`,
        createdBy: userId,
        categoryId: i % 7 === 0 ? null : categoryIds[i % 50]!,
        ...origins[i % 4],
      })),
    });
    await db.postTagLink.createMany({
      data: postIds.flatMap((postId, i) =>
        [0, 1, 2].map((k) => ({
          postId,
          tagId: tagIds[(i * 3 + k * 167) % 500]!,
          locationId: ids.locationA1,
        })),
      ),
    });
    await db.postTarget.createMany({
      data: targetIds.map((id, i) => {
        const at = new Date(start + (i % 90) * 24 * HOUR + (i % 10) * HOUR);
        return {
          id,
          postId: postIds[i]!,
          locationId: ids.locationA1,
          accountId: accounts[i % 2]!,
          platform: i % 2 ? ('FACEBOOK' as const) : ('INSTAGRAM' as const),
          format: (['PHOTO', 'CAROUSEL', 'REEL', 'VIDEO'] as const)[i % 4]!,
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
    await db.$executeRaw`ANALYZE posts, post_targets, post_metrics, post_tag_links, post_tags, post_categories`;
    const api = await as();
    const query = { from: '2027-01-01', to: '2027-03-31' };
    /** p95 de 20 chamadas (o 19º menor tempo). */
    const p95 = async (call: () => Promise<{ status: number }>) => {
      const times: number[] = [];
      for (let i = 0; i < 20; i++) {
        const t0 = performance.now();
        expect((await call()).status).toBe(200);
        times.push(performance.now() - t0);
      }
      return times.sort((a, b) => a - b)[18]!;
    };
    for (const dimension of ['CATEGORY', 'TAG', 'ORIGIN', 'FORMAT'] as const) {
      expect(await p95(() => api.breakdown(dimension, query)), dimension).toBeLessThan(500);
    }
    const body = (await api.breakdown('CATEGORY', query)).body as MetricsBreakdownResponse;
    expect(body.total.posts).toBe(5000);
    expect(body.groups).toHaveLength(51);

    // Os limites de leitura (metrics_read) não entram na medição.
    await redis.flushdb();
    // CAT-NF2: os três filtros juntos contra o mesmo período sem filtro.
    const filtered = {
      ...query,
      categoryIds: [...categoryIds.slice(0, 20), 'NONE'].join(','),
      tagIds: tagIds.slice(0, 20).join(','),
      origins: 'COMPOSER,CSV,QUEUE',
    };
    const median = async (call: () => Promise<{ status: number }>) => {
      const times: number[] = [];
      for (let i = 0; i < 9; i++) {
        const t0 = performance.now();
        expect((await call()).status).toBe(200);
        times.push(performance.now() - t0);
      }
      return times.sort((a, b) => a - b)[4]!;
    };
    for (const route of ['overview', 'posts'] as const) {
      const call = (q: Query) =>
        route === 'posts' ? api.posts({ ...q, sort: 'engagement', pageSize: 100 }) : api.overview(q);
      const plain = await median(() => call(query));
      const withFilters = await median(() => call(filtered));
      // 20% do tempo sem filtro, com 25 ms de folga para o ruído de medir poucos milissegundos.
      expect(withFilters, route).toBeLessThan(Math.max(plain * 1.2, plain + 25));
      expect(withFilters, route).toBeLessThan(500);
    }
  }, 180_000);
});
