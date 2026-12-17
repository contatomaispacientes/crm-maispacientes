/**
 * Metas do mês e progresso (spec 13, tarefa 3), com Postgres, RLS e Redis reais: rotas, padrões,
 * limites, auditoria, progresso igual aos KPIs (MTA-01.2), mês fechado, janela, PDF, acesso,
 * isolamento, 429 e MTA-NF1.
 */
import { randomUUID } from 'node:crypto';
import {
  ALERT_DEFAULTS,
  daysInMonth,
  goalCurrentFromKpis,
  type GoalsProgressResponse,
  type GoalsResponse,
  type MetricsOverviewResponse,
  startOfDayInTimeZone,
} from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { GOALS_TITLE } from '../../src/modules/reports/monthly-report.pdf';
import { addMonths, currentMonth, lastDayOf, monthRange } from '../../src/modules/reports/report-month';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { pdfText } from '../pdf-text';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

const SP = 'America/Sao_Paulo';
const HOUR = 3_600_000;

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let userId: string;
let userB: string;
let ig: string;

type Role = 'MANAGER' | 'EDITOR' | 'VIEWER';

const thisMonth = () => currentMonth(new Date(), SP);
const lastMonth = () => addMonths(thisMonth(), -1);

async function as(role: Role = 'MANAGER', locationId = ids.locationA1, sub = userId, agencyId = ids.agencyA) {
  await db.locationUser.updateMany({ where: { userId, locationId: ids.locationA1 }, data: { role } });
  const token = new JwtService().sign(
    { sub, agencyId, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
  const base = `/api/v1/locations/${locationId}`;
  const auth = (req: request.Test) => req.set('Authorization', `Bearer ${token}`);
  const http = () => request(app.getHttpServer());
  return {
    get: () => auth(http().get(`${base}/goals`)),
    put: (body: object) => auth(http().put(`${base}/goals`).send(body)),
    progress: (month?: string) =>
      auth(
        http()
          .get(`${base}/goals/progress`)
          .query(month ? { month } : {}),
      ),
    overview: (from: string, to: string) => auth(http().get(`${base}/metrics/overview`).query({ from, to })),
    pdf: (month: string) =>
      auth(http().get(`${base}/reports/monthly`).query({ month }))
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        }),
  };
}

async function newAccount(locationId: string) {
  const account = await db.socialAccount.create({
    data: {
      locationId,
      platform: 'INSTAGRAM',
      authProvider: 'META_FACEBOOK',
      type: 'INSTAGRAM_BUSINESS',
      externalId: randomUUID(),
      name: 'Conta IG',
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return account.id;
}

interface Seed {
  publishedAt: Date;
  reach: number | null;
  likes: number | null;
}

/** Destinos publicados direto no banco, com o último valor coletado. */
async function seedPublished(rows: Seed[], locationId = ids.locationA1, accountId = ig) {
  const createdBy = locationId === ids.locationB1 ? userB : userId;
  const posts = rows.map(() => ({ id: randomUUID(), locationId, caption: 'Legenda', createdBy }));
  await db.post.createMany({ data: posts });
  const targets = rows.map((r, i) => ({
    id: randomUUID(),
    postId: posts[i]!.id,
    locationId,
    accountId,
    platform: 'INSTAGRAM' as const,
    format: 'PHOTO' as const,
    status: 'PUBLISHED' as const,
    runAt: r.publishedAt,
    publishedAt: r.publishedAt,
    externalId: randomUUID(),
  }));
  await db.postTarget.createMany({ data: targets });
  await db.postMetric.createMany({
    data: rows.map((r, i) => ({
      targetId: targets[i]!.id,
      locationId,
      stage: 'T24H' as const,
      collectedAt: new Date(r.publishedAt.getTime() + 24 * HOUR),
      reach: r.reach,
      views: r.reach === null ? null : r.reach * 2,
      likes: r.likes,
      comments: r.likes === null ? null : 1,
    })),
  });
}

/** Instante dentro do mês corrente e antes de agora (mesmo no primeiro minuto do mês). */
function earlierThisMonth(offsetMs: number) {
  const start = startOfDayInTimeZone(`${thisMonth()}-01`, SP).getTime();
  return new Date(Math.max(start + 1_000, Date.now() - 60_000 - offsetMs));
}

/** Instante de `day` do mês às `hour` em São Paulo (UTC−3). */
const spInstant = (month: string, day: number, hour: number) =>
  new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, day, hour + 3));

const ALERTS = {
  noPostsEnabled: false,
  noPostsDays: 7,
  engagementDropEnabled: true,
  engagementDropPct: 40,
  goalsBehindEnabled: false,
};

const FULL = {
  goals: [
    { metric: 'FOLLOWER_GROWTH', target: 150 },
    { metric: 'POSTS', target: 8 },
    { metric: 'ENGAGEMENT_RATE', target: 3.25 },
    { metric: 'REACH', target: 50_000 },
  ],
  alerts: ALERTS,
};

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
  ig = await newAccount(ids.locationA1);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await db.$disconnect();
});

describe('metas e alertas', () => {
  it('[MTA-01.1][MTA-03.5] sem nada gravado: nenhuma meta, alertas padrão e nulos', async () => {
    const res = await (await as('VIEWER')).get();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ goals: [], alerts: { ...ALERT_DEFAULTS }, updatedAt: null, updatedBy: null });
  });

  it('[MTA-01.1][MTA-01.3][MTA-03.5] PUT substitui as metas inteiras e grava os alertas, com auditoria antes/depois', async () => {
    const api = await as('MANAGER');
    const first = await api.put(FULL);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const body = first.body as GoalsResponse;
    // Na ordem de GOAL_METRICS, a taxa em percentual com as casas.
    expect(body.goals).toEqual([
      { metric: 'POSTS', target: 8 },
      { metric: 'REACH', target: 50_000 },
      { metric: 'ENGAGEMENT_RATE', target: 3.25 },
      { metric: 'FOLLOWER_GROWTH', target: 150 },
    ]);
    expect(body.alerts).toEqual(ALERTS);
    expect(body.updatedBy).toBe('Editor A');
    expect(Date.parse(body.updatedAt!)).toBeGreaterThan(Date.now() - 60_000);
    expect((await api.get()).body).toEqual(body);

    // Remover: o PUT com uma meta só apaga as outras.
    const second = await api.put({ goals: [{ metric: 'REACH', target: 1_000 }], alerts: ALERT_DEFAULTS });
    expect(second.status).toBe(200);
    expect(second.body.goals).toEqual([{ metric: 'REACH', target: 1_000 }]);
    expect(second.body.alerts).toEqual(ALERT_DEFAULTS);
    expect(await db.locationGoal.count({ where: { locationId: ids.locationA1 } })).toBe(1);

    // Sem metas: os alertas seguem gravados (a data vem deles).
    const third = await api.put({ goals: [], alerts: ALERTS });
    expect(third.body.goals).toEqual([]);
    expect(third.body.updatedBy).toBe('Editor A');

    const audits = await db.auditLog.findMany({
      where: { action: 'goals.updated', locationId: ids.locationA1 },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits).toHaveLength(3);
    expect(audits.every((a) => a.userId === userId && a.entityId === ids.locationA1)).toBe(true);
    expect(audits[0]!.data).toEqual({
      before: { goals: [], alerts: { ...ALERT_DEFAULTS } },
      after: { goals: body.goals, alerts: ALERTS },
    });
    expect(audits[1]!.data).toEqual({
      before: { goals: body.goals, alerts: ALERTS },
      after: { goals: [{ metric: 'REACH', target: 1_000 }], alerts: { ...ALERT_DEFAULTS } },
    });
  });

  it('[MTA-01.1][MTA-01.3] dois PUT ao mesmo tempo: ambos 200, estado final de um deles e duas auditorias', async () => {
    const api = await as('MANAGER');
    const a = { goals: [{ metric: 'POSTS', target: 8 }], alerts: ALERTS };
    const b = {
      goals: [
        { metric: 'POSTS', target: 12 },
        { metric: 'REACH', target: 9_000 },
      ],
      alerts: ALERT_DEFAULTS,
    };
    // Algumas rodadas sem nada gravado: a corrida no `deleteMany` + `createMany` e no upsert dos alertas.
    for (let round = 0; round < 5; round += 1) {
      await db.locationGoal.deleteMany({ where: { locationId: ids.locationA1 } });
      await db.locationAlertSettings.deleteMany({ where: { locationId: ids.locationA1 } });
      await db.auditLog.deleteMany({ where: { action: 'goals.updated', locationId: ids.locationA1 } });
      const [ra, rb] = await Promise.all([api.put(a), api.put(b)]);
      expect(ra.status, JSON.stringify(ra.body)).toBe(200);
      expect(rb.status, JSON.stringify(rb.body)).toBe(200);
      const final = (await api.get()).body as GoalsResponse;
      const expected = [
        { goals: a.goals, alerts: a.alerts },
        { goals: b.goals, alerts: b.alerts },
      ];
      expect(expected).toContainEqual({ goals: final.goals, alerts: final.alerts });
      expect(
        await db.auditLog.count({ where: { action: 'goals.updated', locationId: ids.locationA1 } }),
      ).toBe(2);
    }
  });

  it('[MTA-01.1] limites de cada meta e dos alertas → 400 VALIDATION_ERROR, sem gravar nada', async () => {
    const api = await as('MANAGER');
    const goal = (metric: string, target: unknown) => ({ goals: [{ metric, target }], alerts: ALERTS });
    const invalid: object[] = [
      goal('POSTS', 0),
      goal('POSTS', 1_001),
      goal('POSTS', 1.5),
      goal('REACH', 100_000_001),
      goal('ENGAGEMENT_RATE', 0.05),
      goal('ENGAGEMENT_RATE', 100.01),
      goal('ENGAGEMENT_RATE', 3.125),
      goal('FOLLOWER_GROWTH', 1_000_001),
      goal('FOLLOWERS', 10),
      goal('POSTS', '8'),
      {
        goals: [
          { metric: 'POSTS', target: 8 },
          { metric: 'POSTS', target: 9 },
        ],
        alerts: ALERTS,
      },
      { goals: [], alerts: { ...ALERTS, noPostsDays: 0 } },
      { goals: [], alerts: { ...ALERTS, noPostsDays: 15 } },
      { goals: [], alerts: { ...ALERTS, engagementDropPct: 9 } },
      { goals: [], alerts: { ...ALERTS, engagementDropPct: 91 } },
      { goals: [] },
      { goals: [], alerts: ALERTS, locationId: ids.locationB1 },
    ];
    for (const body of invalid) {
      const res = await api.put(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    // Os extremos valem.
    const ok = await api.put({
      goals: [
        { metric: 'POSTS', target: 1_000 },
        { metric: 'REACH', target: 1 },
        { metric: 'ENGAGEMENT_RATE', target: 0.1 },
        { metric: 'FOLLOWER_GROWTH', target: 1_000_000 },
      ],
      alerts: { ...ALERTS, noPostsDays: 14, engagementDropPct: 10 },
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await db.auditLog.count({ where: { action: 'goals.updated', locationId: ids.locationA1 } })).toBe(
      1,
    );
  });
});

describe('progresso', () => {
  it('[MTA-01.2][MTA-02.1] mês corrente: atual igual aos KPIs do overview do mês, esperado pelo ritmo', async () => {
    await seedPublished([
      { publishedAt: earlierThisMonth(0), reach: 1_000, likes: 40 },
      { publishedAt: earlierThisMonth(1_000), reach: 500, likes: 10 },
      { publishedAt: earlierThisMonth(2_000), reach: null, likes: null },
      // Mês anterior: não entra.
      { publishedAt: spInstant(lastMonth(), 10, 12), reach: 9_000, likes: 900 },
    ]);
    const api = await as('MANAGER');
    await api.put({
      goals: [
        { metric: 'POSTS', target: 2 },
        { metric: 'REACH', target: 100_000_000 },
        { metric: 'ENGAGEMENT_RATE', target: 100 },
        { metric: 'FOLLOWER_GROWTH', target: 10 },
      ],
      alerts: ALERT_DEFAULTS,
    });

    const viewer = await as('VIEWER');
    const res = await viewer.progress();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body as GoalsProgressResponse;
    const month = thisMonth();
    const [year, m] = month.split('-').map(Number) as [number, number];
    const days = daysInMonth(year, m);
    const range = monthRange(month, new Date(), SP);
    const overview = (await viewer.overview(range.from, range.to)).body as MetricsOverviewResponse;

    expect(body.month).toBe(month);
    expect(body.closed).toBe(false);
    expect(body.daysInMonth).toBe(days);
    expect(body.dayOfMonth).toBe(Number(range.to.slice(8, 10)));
    expect(body.freshness).toEqual(overview.freshness);
    expect(body.goals.map((g) => g.metric)).toEqual(['POSTS', 'REACH', 'ENGAGEMENT_RATE', 'FOLLOWER_GROWTH']);
    for (const goal of body.goals) {
      expect(goal.current, goal.metric).toBe(goalCurrentFromKpis(goal.metric, overview.kpis));
    }
    const [posts, reach, rate, growth] = body.goals as [
      GoalsProgressResponse['goals'][number],
      GoalsProgressResponse['goals'][number],
      GoalsProgressResponse['goals'][number],
      GoalsProgressResponse['goals'][number],
    ];
    expect(posts).toMatchObject({ current: 3, status: 'ACHIEVED' });
    expect(posts.expected).toBeCloseTo((2 * body.dayOfMonth) / days, 4);
    expect(reach).toMatchObject({ current: 1_500, status: 'BEHIND' });
    expect(reach.expected).toBeCloseTo((100_000_000 * body.dayOfMonth) / days, 4);
    // Σ engajamento ÷ Σ alcance, em percentual; a taxa não acumula: o esperado é a meta.
    expect(rate.current).toBeCloseTo(((41 + 11) / 1_500) * 100, 3);
    expect(rate).toMatchObject({ expected: 100, status: 'BEHIND' });
    // Sem seguidores coletados: sem dados.
    expect(growth).toMatchObject({ current: null, status: 'NO_DATA' });
  });

  it('[MTA-02.1] mês fechado: dia = último, esperado = meta inteira; sem metas, lista vazia', async () => {
    const month = lastMonth();
    await seedPublished([
      { publishedAt: spInstant(month, 3, 10), reach: 2_000, likes: 100 },
      { publishedAt: spInstant(month, 15, 10), reach: 1_000, likes: 20 },
    ]);
    const api = await as('MANAGER');
    expect((await api.progress(month)).body.goals).toEqual([]);
    await api.put({
      goals: [
        { metric: 'POSTS', target: 2 },
        { metric: 'REACH', target: 3_001 },
        { metric: 'ENGAGEMENT_RATE', target: 4 },
      ],
      alerts: ALERT_DEFAULTS,
    });
    const res = await api.progress(month);
    expect(res.status).toBe(200);
    const [year, m] = month.split('-').map(Number) as [number, number];
    expect(res.body).toMatchObject({ month, closed: true, dayOfMonth: daysInMonth(year, m) });
    expect(res.body.daysInMonth).toBe(daysInMonth(year, m));
    const overview = (await api.overview(`${month}-01`, lastDayOf(month))).body as MetricsOverviewResponse;
    expect(res.body.goals).toEqual([
      { metric: 'POSTS', target: 2, current: 2, expected: 2, status: 'ACHIEVED' },
      { metric: 'REACH', target: 3_001, current: 3_000, expected: 3_001, status: 'BEHIND' },
      {
        metric: 'ENGAGEMENT_RATE',
        target: 4,
        current: goalCurrentFromKpis('ENGAGEMENT_RATE', overview.kpis),
        expected: 4,
        status: 'ACHIEVED',
      },
    ]);
  });

  it('[MTA-02.1] mês fora da janela (13 meses atrás, futuro) ou malformado → 400 VALIDATION_ERROR', async () => {
    const api = await as('VIEWER');
    expect((await api.progress(addMonths(thisMonth(), -12))).status).toBe(200);
    for (const month of [addMonths(thisMonth(), -13), addMonths(thisMonth(), 1), '2026-13', '2026-1', 'x']) {
      const res = await api.progress(month);
      expect(res.status, month).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });
});

describe('PDF mensal', () => {
  it('[MTA-02.3] seção "Metas do mês" com resultado e "Atingida"/"Não atingida" só quando há metas', async () => {
    const month = lastMonth();
    await seedPublished([
      { publishedAt: spInstant(month, 3, 10), reach: 2_000, likes: 100 },
      { publishedAt: spInstant(month, 15, 10), reach: 1_000, likes: 20 },
    ]);
    const api = await as('MANAGER');
    const without = await api.pdf(month);
    expect(without.status).toBe(200);
    expect(pdfText(without.body as Buffer)).not.toContain(GOALS_TITLE);

    await api.put({
      goals: [
        { metric: 'POSTS', target: 2 },
        { metric: 'REACH', target: 12_345 },
      ],
      alerts: ALERT_DEFAULTS,
    });
    const res = await (await as('VIEWER')).pdf(month);
    expect(res.status).toBe(200);
    const text = pdfText(res.body as Buffer);
    expect(text).toContain(GOALS_TITLE);
    for (const expected of ['Posts publicados', 'Alcance', '12.345', '3.000', 'Atingida', 'Não atingida']) {
      expect(text, expected).toContain(expected);
    }
    expect(text.indexOf(GOALS_TITLE)).toBeGreaterThan(text.indexOf('Top 5 posts por engajamento'));
  });
});

describe('acesso, isolamento e limites', () => {
  it('[MTA-04.1] EDITOR e VIEWER leem metas e progresso, mas não mudam (403 FORBIDDEN)', async () => {
    for (const role of ['EDITOR', 'VIEWER'] as const) {
      const api = await as(role);
      expect((await api.get()).status).toBe(200);
      expect((await api.progress()).status).toBe(200);
      const res = await api.put(FULL);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
    expect(await db.locationGoal.count({ where: { locationId: ids.locationA1 } })).toBe(0);
    expect(await db.locationAlertSettings.count({ where: { locationId: ids.locationA1 } })).toBe(0);
  });

  it('[MTA-04.2] sub-conta de outra agência ou sem vínculo → 404 nas três rotas, sem escrever nada', async () => {
    await db.locationGoal.create({
      data: { locationId: ids.locationB1, metric: 'POSTS', target: 5, updatedBy: userB },
    });
    for (const locationId of [ids.locationB1, ids.locationA2]) {
      const api = await as('MANAGER', locationId);
      for (const res of [await api.get(), await api.progress(), await api.put(FULL)]) {
        expect(res.status, locationId).toBe(404);
        expect(res.body.error.code).toBe('LOCATION_NOT_FOUND');
      }
    }
    const rows = await db.locationGoal.findMany({
      where: { locationId: { in: [ids.locationB1, ids.locationA2] } },
    });
    expect(rows.map((r) => [r.locationId, r.metric, r.target.toNumber()])).toEqual([
      [ids.locationB1, 'POSTS', 5],
    ]);
    expect(
      await db.locationAlertSettings.count({
        where: { locationId: { in: [ids.locationB1, ids.locationA2] } },
      }),
    ).toBe(0);
  });

  it('[MTA-04.3] leitura: o 121º pedido no minuto → 429 RATE_LIMITED com Retry-After', async () => {
    const api = await as('VIEWER');
    for (let i = 0; i < 120; i += 1) {
      expect((await (i % 2 ? api.get() : api.progress())).status).toBe(200);
    }
    for (const res of [await api.get(), await api.progress()]) {
      expect(res.status).toBe(429);
      expect(res.body.error.code).toBe('RATE_LIMITED');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    }
  });

  it('[MTA-04.3] escrita: o 121º PUT no minuto → 429 RATE_LIMITED com Retry-After', async () => {
    const api = await as('MANAGER');
    for (let i = 0; i < 120; i += 1) expect((await api.put(FULL)).status).toBe(200);
    const res = await api.put(FULL);
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('desempenho', () => {
  it('[MTA-NF1] progresso do mês com 5.000 destinos publicados: p95 ≤ 500 ms', async () => {
    const n = 5_000;
    const start = startOfDayInTimeZone(`${thisMonth()}-01`, SP).getTime();
    const span = Math.max(1, Date.now() - 60_000 - start);
    const postIds = Array.from({ length: n }, () => randomUUID());
    const targetIds = Array.from({ length: n }, () => randomUUID());
    await db.post.createMany({
      data: postIds.map((id) => ({ id, locationId: ids.locationA1, caption: 'Legenda', createdBy: userId })),
    });
    await db.postTarget.createMany({
      data: targetIds.map((id, i) => {
        const at = new Date(start + Math.floor((span * i) / n));
        return {
          id,
          postId: postIds[i]!,
          locationId: ids.locationA1,
          accountId: ig,
          platform: 'INSTAGRAM' as const,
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
      })),
    });
    // Estatísticas como em produção (autovacuum), como em metrics-export.int-spec.ts.
    await db.$executeRaw`ANALYZE posts, post_targets, post_metrics`;
    const api = await as('MANAGER');
    await api.put(FULL);

    const viewer = await as('VIEWER');
    expect((await viewer.progress()).body.goals[0]).toMatchObject({ metric: 'POSTS', current: n });
    const durations: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const t0 = performance.now();
      const res = await viewer.progress();
      durations.push(performance.now() - t0);
      expect(res.status).toBe(200);
    }
    durations.sort((a, b) => a - b);
    const p95 = durations[Math.ceil(durations.length * 0.95) - 1]!;
    console.info(`[MTA-NF1] progresso com 5.000 destinos: p95 ${p95.toFixed(0)} ms`);
    expect(p95, `p95 ${p95.toFixed(0)} ms`).toBeLessThanOrEqual(500);
  });
});
