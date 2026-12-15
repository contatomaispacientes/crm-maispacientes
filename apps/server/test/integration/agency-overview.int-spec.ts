/**
 * Visão da agência (spec 07, tarefa 3): sub-contas que cada usuário acessa, números iguais ao
 * `overview` de cada sub-conta, alertas, validação, limite e volume, com Postgres e RLS reais.
 */
import { randomUUID } from 'node:crypto';
import {
  addDays,
  type AgencyOverviewResponse,
  localDate,
  type MetricsOverviewResponse,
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
let memberA: string;
let ownerA: string;
let locationA3: string;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TZ = 'America/Sao_Paulo';

type Role = 'OWNER' | 'ADMIN' | 'MEMBER';

function tokenOf(sub: string, agencyId: string, agencyRole: Role) {
  return new JwtService().sign(
    { sub, agencyId, agencyRole, scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
}

const overviewAs = (token: string, query: Record<string, string> = {}) =>
  request(app.getHttpServer())
    .get('/api/v1/agency/overview')
    .set('Authorization', `Bearer ${token}`)
    .query(query);

async function newUser(agencyId: string, agencyRole: Role) {
  const user = await db.user.create({
    data: {
      agencyId,
      name: `Pessoa ${randomUUID().slice(0, 8)}`,
      email: `${randomUUID()}@teste.local`,
      agencyRole,
    },
  });
  return user.id;
}

async function newAccount(
  locationId: string,
  platform: SocialPlatform,
  status: 'ACTIVE' | 'NEEDS_REAUTH' | 'DISCONNECTED' = 'ACTIVE',
  connectedAt = new Date(),
) {
  const account = await db.socialAccount.create({
    data: {
      locationId,
      platform,
      authProvider: 'META_FACEBOOK',
      type: platform === 'FACEBOOK' ? 'FACEBOOK_PAGE' : 'INSTAGRAM_BUSINESS',
      externalId: randomUUID(),
      name: `Conta ${platform}`,
      status,
      ...(status === 'NEEDS_REAUTH' && { statusReason: 'TOKEN_EXPIRED' as const }),
      statusChangedAt: new Date(),
      connectedAt,
    },
  });
  return account.id;
}

/** Destino publicado (ou agendado) direto no banco, com as métricas do último marco. */
async function seedTarget(
  locationId: string,
  accountId: string,
  at: Date,
  {
    status = 'PUBLISHED' as 'PUBLISHED' | 'SCHEDULED',
    reach = 100 as number | null,
    likes = 10,
    platform = 'INSTAGRAM' as SocialPlatform,
  } = {},
) {
  const createdBy = memberA;
  const post = await db.post.create({ data: { locationId, caption: 'Legenda', createdBy } });
  const target = await db.postTarget.create({
    data: {
      postId: post.id,
      locationId,
      accountId,
      platform,
      format: 'PHOTO',
      status,
      runAt: at,
      publishedAt: status === 'PUBLISHED' ? at : null,
      externalId: status === 'PUBLISHED' ? randomUUID() : null,
    },
  });
  if (status === 'PUBLISHED') {
    await db.postMetric.create({
      data: {
        targetId: target.id,
        locationId,
        stage: 'T24H',
        collectedAt: new Date(at.getTime() + DAY),
        reach,
        likes,
        comments: 2,
      },
    });
  }
}

async function sync(locationId: string, accountId: string, lastSuccessAt: Date | null) {
  await db.metricSync.create({
    data: { accountId, locationId, lastSuccessAt, nextRunAt: new Date(Date.now() + DAY) },
  });
}

/** O mesmo `overview` que a página Estatísticas pede, para o preset de `days` dias. */
async function statisticsOverview(locationId: string, days: number, timezone = TZ) {
  const to = localDate(Date.now(), timezone);
  const res = await request(app.getHttpServer())
    .get(`/api/v1/locations/${locationId}/metrics/overview`)
    .set('Authorization', `Bearer ${tokenOf(ownerA, ids.agencyA, 'OWNER')}`)
    .query({ from: addDays(to, -(days - 1)), to });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as MetricsOverviewResponse;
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
  memberA = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  ownerA = await newUser(ids.agencyA, 'OWNER');
  locationA3 = randomUUID();
  await db.location.createMany({
    data: [
      { id: locationA3, agencyId: ids.agencyA, name: 'Clínica A3', timezone: 'America/Manaus' },
      { agencyId: ids.agencyA, name: 'Clínica arquivada', status: 'ARCHIVED' },
    ],
  });
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[REL-01] visão da agência', () => {
  it('[REL-01.1][REL-01.2][REL-05.1] OWNER vê as sub-contas ativas da agência com os números do overview de cada uma', async () => {
    const igA1 = await newAccount(ids.locationA1, 'INSTAGRAM');
    const fbA1 = await newAccount(ids.locationA1, 'FACEBOOK');
    const igA2 = await newAccount(ids.locationA2, 'INSTAGRAM');
    const now = Date.now();
    // Período atual e anterior (para a variação), e um fora dos dois.
    await seedTarget(ids.locationA1, igA1, new Date(now - 2 * DAY), { reach: 500, likes: 40 });
    await seedTarget(ids.locationA1, fbA1, new Date(now - 5 * DAY), {
      reach: 300,
      likes: 20,
      platform: 'FACEBOOK',
    });
    await seedTarget(ids.locationA1, igA1, new Date(now - 40 * DAY), { reach: 200, likes: 10 });
    await seedTarget(ids.locationA2, igA2, new Date(now - 10 * DAY), { reach: null, likes: 5 });
    await seedTarget(ids.locationA2, igA2, new Date(now - 100 * DAY), { reach: 900 });

    for (const preset of ['7', '30', '90'] as const) {
      const res = await overviewAs(tokenOf(ownerA, ids.agencyA, 'OWNER'), { preset });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const body = res.body as AgencyOverviewResponse;
      expect(body.items.map((i) => i.name)).toEqual(['Clínica A1', 'Clínica A2', 'Clínica A3']);
      const to = localDate(Date.now(), TZ);
      expect(body.range).toMatchObject({ from: addDays(to, -(Number(preset) - 1)), to });

      for (const item of body.items) {
        const expected = await statisticsOverview(item.locationId, Number(preset), item.timezone);
        expect(item.kpis, `${item.name} ${preset}`).toEqual({
          posts: expected.kpis.posts,
          reach: expected.kpis.reach,
          engagement: expected.kpis.engagement,
          engagementRate: expected.kpis.engagementRate,
        });
      }
    }

    // Sem preset vale 30 dias.
    const standard = (await overviewAs(tokenOf(ownerA, ids.agencyA, 'OWNER'))).body as AgencyOverviewResponse;
    const a1 = standard.items.find((i) => i.locationId === ids.locationA1)!;
    expect(a1.kpis.posts.value).toBe(2);
    expect(a1.kpis.reach.value).toBe(800);
    expect(a1.kpis.posts.previous).toBe(1);
    expect(a1.kpis.posts.deltaPct).toBe(100);
    expect(standard.items.find((i) => i.locationId === locationA3)?.timezone).toBe('America/Manaus');
  });

  it('[REL-01.1][REL-05.1][REL-05.2] MEMBER vê só as sub-contas a que tem acesso; nada de outra agência', async () => {
    const member = await overviewAs(tokenOf(memberA, ids.agencyA, 'MEMBER'));
    expect(member.status).toBe(200);
    expect((member.body as AgencyOverviewResponse).items.map((i) => i.locationId)).toEqual([ids.locationA1]);

    // VIEWER também tem METRICS_VIEW.
    await db.locationUser.updateMany({ where: { userId: memberA }, data: { role: 'VIEWER' } });
    const viewer = await overviewAs(tokenOf(memberA, ids.agencyA, 'MEMBER'));
    expect((viewer.body as AgencyOverviewResponse).items.map((i) => i.locationId)).toEqual([ids.locationA1]);

    // MEMBER sem vínculo nenhum: lista vazia.
    const loose = await newUser(ids.agencyA, 'MEMBER');
    expect((await overviewAs(tokenOf(loose, ids.agencyA, 'MEMBER'))).body.items).toEqual([]);

    // ADMIN da agência A vê as três; OWNER da B só a B1.
    const admin = await newUser(ids.agencyA, 'ADMIN');
    expect((await overviewAs(tokenOf(admin, ids.agencyA, 'ADMIN'))).body.items).toHaveLength(3);
    const ownerB = await newUser(ids.agencyB, 'OWNER');
    const b = (await overviewAs(tokenOf(ownerB, ids.agencyB, 'OWNER'))).body as AgencyOverviewResponse;
    expect(b.items.map((i) => i.locationId)).toEqual([ids.locationB1]);
  });

  it('[REL-01.3] alertas: sem agendados em 7 dias, contas a reconectar e estatísticas paradas', async () => {
    const now = Date.now();
    // A1: agendado em 3 dias, duas contas a reconectar, IG com coleta recente.
    const igA1 = await newAccount(ids.locationA1, 'INSTAGRAM');
    await sync(ids.locationA1, igA1, new Date(now - HOUR));
    await seedTarget(ids.locationA1, igA1, new Date(now + 3 * DAY), { status: 'SCHEDULED' });
    await newAccount(ids.locationA1, 'FACEBOOK', 'NEEDS_REAUTH');
    await newAccount(ids.locationA1, 'INSTAGRAM', 'NEEDS_REAUTH');
    await newAccount(ids.locationA1, 'INSTAGRAM', 'DISCONNECTED', new Date(now - 10 * DAY));
    // A2: só agendado daqui a 10 dias; IG ativa sem coleta há 30 h.
    const igA2 = await newAccount(ids.locationA2, 'INSTAGRAM', 'ACTIVE', new Date(now - 10 * DAY));
    await sync(ids.locationA2, igA2, new Date(now - 30 * HOUR));
    await seedTarget(ids.locationA2, igA2, new Date(now + 10 * DAY), { status: 'SCHEDULED' });
    // A3: conta nova, sem coleta ainda (conta a partir da conexão: não está parada).
    await newAccount(locationA3, 'FACEBOOK');

    const res = await overviewAs(tokenOf(ownerA, ids.agencyA, 'OWNER'));
    expect(res.status).toBe(200);
    const alerts = Object.fromEntries(
      (res.body as AgencyOverviewResponse).items.map((i) => [i.locationId, i.alerts]),
    );
    expect(alerts[ids.locationA1]).toEqual({ noScheduled: false, needsReauth: 2, staleMetrics: false });
    expect(alerts[ids.locationA2]).toEqual({ noScheduled: true, needsReauth: 0, staleMetrics: true });
    expect(alerts[locationA3]).toEqual({ noScheduled: true, needsReauth: 0, staleMetrics: false });
  });

  it('[REL-05.1] exige sessão e query válida', async () => {
    expect((await request(app.getHttpServer()).get('/api/v1/agency/overview')).status).toBe(401);
    const token = tokenOf(ownerA, ids.agencyA, 'OWNER');
    const queries: Array<Record<string, string>> = [
      { preset: '15' },
      { preset: '30', extra: '1' },
      { preset: "30' OR 1=1" },
    ];
    for (const query of queries) {
      const res = await overviewAs(token, query);
      expect(res.status, JSON.stringify(query)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('[REL-05.3] agency_overview: a 31ª consulta no minuto → 429 RATE_LIMITED com Retry-After', async () => {
    const token = tokenOf(ownerA, ids.agencyA, 'OWNER');
    for (let i = 0; i < 30; i++) expect((await overviewAs(token, { preset: '7' })).status).toBe(200);
    const res = await overviewAs(token, { preset: '7' });
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    // O limite é por usuário: outro usuário segue liberado.
    const other = await newUser(ids.agencyA, 'ADMIN');
    expect((await overviewAs(tokenOf(other, ids.agencyA, 'ADMIN'), { preset: '7' })).status).toBe(200);
  });
});

describe('[REL-NF1] volume', () => {
  it('[REL-NF1] 50 sub-contas e 30 dias: p95 ≤ 2 s', async () => {
    const agencyId = randomUUID();
    await db.agency.create({ data: { id: agencyId, name: `Agência volume ${agencyId.slice(0, 8)}` } });
    const owner = await newUser(agencyId, 'OWNER');
    const locations = Array.from({ length: 50 }, (_, i) => ({
      id: randomUUID(),
      agencyId,
      name: `Volume ${String(i).padStart(2, '0')}`,
    }));
    await db.location.createMany({ data: locations });
    const now = Date.now();
    for (const location of locations) {
      const ig = await newAccount(location.id, 'INSTAGRAM');
      const fb = await newAccount(location.id, 'FACEBOOK');
      await sync(location.id, ig, new Date(now - HOUR));
      const posts = Array.from({ length: 10 }, () => randomUUID());
      await db.post.createMany({
        data: posts.map((id) => ({ id, locationId: location.id, caption: 'Volume', createdBy: owner })),
      });
      const targets = posts.map((postId, i) => ({
        id: randomUUID(),
        postId,
        locationId: location.id,
        accountId: i % 2 ? fb : ig,
        platform: (i % 2 ? 'FACEBOOK' : 'INSTAGRAM') as SocialPlatform,
        format: 'PHOTO' as const,
        status: 'PUBLISHED' as const,
        runAt: new Date(now - (i * 5 + 1) * DAY),
        publishedAt: new Date(now - (i * 5 + 1) * DAY),
        externalId: randomUUID(),
      }));
      await db.postTarget.createMany({ data: targets });
      await db.postMetric.createMany({
        data: targets.map((t, i) => ({
          targetId: t.id,
          locationId: location.id,
          stage: 'T24H' as const,
          collectedAt: new Date(now - i * DAY),
          reach: 100 + i,
          likes: i,
        })),
      });
    }

    const token = tokenOf(owner, agencyId, 'OWNER');
    const durations: number[] = [];
    for (let i = 0; i < 20; i++) {
      const started = performance.now();
      const res = await overviewAs(token, { preset: '30' });
      durations.push(performance.now() - started);
      expect(res.status).toBe(200);
      expect((res.body as AgencyOverviewResponse).items).toHaveLength(50);
    }
    durations.sort((a, b) => a - b);
    const p95 = durations[Math.ceil(durations.length * 0.95) - 1]!;
    expect(p95, `p95 ${p95.toFixed(0)} ms`).toBeLessThanOrEqual(2000);
  }, 120_000);
});
