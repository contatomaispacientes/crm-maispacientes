/**
 * Dados de demonstração (`pnpm db:seed:demo`), com Postgres, RLS e Redis reais. Garante que a
 * sub-conta de demonstração mostra calendário e estatísticas sem nunca fazer o sistema publicar ou
 * chamar uma rede: o dispatcher, o health check diário e a coleta de métricas não enfileiram nada dela.
 */
import { randomUUID } from 'node:crypto';
import { addDays, localDate } from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Queue } from 'bullmq';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { parseSeedEnv, seed, SEED_AGENCY_ID } from '../../prisma/seed';
import { DEMO_LOCATION_ID, deleteDemo, seedDemo } from '../../prisma/seed-demo';
import { createScheduler } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { SOCIAL_AUTH_QUEUE } from '../../src/modules/connections/social-auth-queue';
import { METRICS_QUEUE } from '../../src/modules/metrics/metrics-queue';
import { PUBLISH_QUEUES } from '../../src/modules/posts/publish-queue';
import { ConnectionsSweepsService } from '../../src/modules/scheduling/connections-sweeps';
import { Dispatcher } from '../../src/modules/scheduling/dispatcher';
import { MetricsSweepService } from '../../src/modules/scheduling/metrics-sweep';
import { LOCK_KEY } from '../../src/modules/scheduling/scheduler-keys';
import { seedTenants, superClient } from '../db';
import { createTestApi, TEST_JWT_SECRET, TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

const OWNER = 'dona@demo.teste';
const TZ = 'America/Sao_Paulo';
const PENDING_STATUSES = ['SCHEDULED', 'QUEUED', 'PUBLISHING', 'RETRYING', 'ON_HOLD'] as const;

const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });
let db: PrismaClient;
let redis: Redis;
let scheduler: INestApplicationContext;
let api: INestApplication;
const where = { locationId: DEMO_LOCATION_ID };

function tokenOf(sub: string, agencyId: string, agencyRole: 'OWNER' | 'MEMBER') {
  return new JwtService().sign(
    { sub, agencyId, agencyRole, scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
}

/** Apaga o que o seed e a demonstração criam: o banco é compartilhado entre os arquivos. */
async function clean() {
  await deleteDemo(inject('databaseUrl'));
  await db.auditLog.deleteMany({ where: { agencyId: SEED_AGENCY_ID } });
  await db.locationUser.deleteMany({ where: { agencyId: SEED_AGENCY_ID } });
  await db.location.deleteMany({ where: { agencyId: SEED_AGENCY_ID } });
  await db.user.deleteMany({ where: { agencyId: SEED_AGENCY_ID } });
  await db.agency.deleteMany({ where: { id: SEED_AGENCY_ID } });
}

const counts = async () => ({
  locations: await db.location.count({ where: { id: DEMO_LOCATION_ID } }),
  accounts: await db.socialAccount.count({ where }),
  posts: await db.post.count({ where }),
  targets: await db.postTarget.count({ where }),
  metrics: await db.postMetric.count({ where }),
  snapshots: await db.postMetricSnapshot.count({ where }),
  daily: await db.accountMetricsDaily.count({ where }),
  syncs: await db.metricSync.count({ where }),
  comments: await db.postComment.count({ where }),
});

/** Jobs de todas as filas que o scheduler alimenta, de uma sub-conta. */
async function jobsOf(queues: Queue[], locationId: string) {
  const out: Array<{ queue: string; name: string }> = [];
  for (const queue of queues) {
    for (const job of await queue.getJobs(['waiting', 'delayed', 'active', 'completed', 'failed'])) {
      if ((job.data as { locationId?: string }).locationId === locationId) {
        out.push({ queue: queue.name, name: job.name });
      }
    }
  }
  return out;
}

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  Object.assign(process.env, testEnv());
  // Outra "instância" tem a trava: o laço deste scheduler não roda sozinho; o teste chama cada passo.
  await redis.set(LOCK_KEY, 'outra-instancia', 'PX', 10 * 60_000);
  scheduler = await createScheduler();
  api = await createTestApi();
  await clean();
  await seed(
    parseSeedEnv({
      NODE_ENV: 'test',
      DATABASE_URL: inject('databaseUrl'),
      SEED_OWNER_EMAIL: OWNER,
      SEED_OWNER_PASSWORD: 'uma-senha-bem-comprida',
    }),
  );
});

afterAll(async () => {
  await clean();
  await api.close();
  await scheduler.close();
  await redis.del(LOCK_KEY);
  redis.disconnect();
  await db.$disconnect();
});

describe('seed de demonstração', () => {
  it('cria a sub-conta uma vez; rodar de novo não duplica; --reset recria do zero', async () => {
    const first = await seedDemo(inject('databaseUrl'));
    expect(first.created).toBe(true);
    const after = await counts();
    expect(after.locations).toBe(1);
    expect(after.accounts).toBe(4);
    expect(after.posts).toBeGreaterThanOrEqual(60);
    expect(after.posts).toBeLessThanOrEqual(95);
    expect(after.daily).toBe(4 * 61);
    expect(after.syncs).toBe(4);

    expect((await seedDemo(inject('databaseUrl'))).created).toBe(false);
    expect(await counts()).toEqual(after);

    const reset = await seedDemo(inject('databaseUrl'), { reset: true });
    expect(reset.created).toBe(true);
    expect(await counts()).toEqual(after);

    const location = await db.location.findUniqueOrThrow({ where: { id: DEMO_LOCATION_ID } });
    expect(location).toMatchObject({ agencyId: SEED_AGENCY_ID, timezone: TZ, status: 'ACTIVE' });
  });

  it('nada que o dispatcher, a coleta ou o health check peguem; contas sem token', async () => {
    const now = new Date();
    expect(await db.postTarget.count({ where: { ...where, status: { in: [...PENDING_STATUSES] } } })).toBe(0);
    expect(await db.postComment.count({ where: { ...where, status: { not: 'PUBLISHED' } } })).toBe(0);
    // Todos os estados de post aparecem (calendário variado).
    const statuses = await db.post.groupBy({ by: ['status'], where, _count: true });
    expect(statuses.map((s) => s.status).sort()).toEqual(
      ['CANCELED', 'DRAFT', 'FAILED', 'PARTIALLY_FAILED', 'PUBLISHED'].sort(),
    );
    // Do futuro, só rascunhos; publicados, só no passado e com link em domínio reservado.
    const future = await db.postTarget.findMany({
      where: { ...where, post: { plannedAt: { gt: now } } },
      select: { status: true, runAt: true },
    });
    expect(future.length).toBeGreaterThan(5);
    expect(future.every((t) => t.status === 'DRAFT' && t.runAt === null)).toBe(true);
    const published = await db.postTarget.findMany({ where: { ...where, status: 'PUBLISHED' } });
    expect(published.length).toBeGreaterThan(40);
    for (const t of published) {
      expect(t.publishedAt!.getTime()).toBeLessThan(now.getTime());
      expect(t.permalink).toMatch(/^https:\/\/exemplo\.invalid\//);
      expect(t.publishStateEnc).toBeNull();
    }
    const failed = await db.postTarget.findMany({ where: { ...where, status: 'FAILED' } });
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((t) => t.failureMessage && t.failureReason)).toBe(true);

    const accounts = await db.socialAccount.findMany({ where });
    expect(new Set(accounts.map((a) => a.platform))).toEqual(new Set(['INSTAGRAM', 'FACEBOOK']));
    for (const a of accounts) {
      expect(a).toMatchObject({ status: 'NEEDS_REAUTH', grantId: null, accessTokenEnc: null });
    }
    expect(await db.socialGrant.count({ where })).toBe(0);

    // Toda coleta encerrada; a diária nunca vence.
    expect(await db.postMetric.count({ where: { ...where, done: false } })).toBe(0);
    expect(await db.postMetric.count({ where })).toBe(published.length);
    const syncs = await db.metricSync.findMany({ where });
    expect(syncs.every((s) => s.nextRunAt.getUTCFullYear() >= 2999)).toBe(true);
  });

  it('o dispatcher, o health check diário e a coleta de métricas não enfileiram nada da demonstração', async () => {
    const publishQueues = PUBLISH_QUEUES.map((name) => scheduler.get<Queue>(getQueueToken(name)));
    const metricsQueue = scheduler.get<Queue>(getQueueToken(METRICS_QUEUE));
    const authQueue = scheduler.get<Queue>(getQueueToken(SOCIAL_AUTH_QUEUE));
    const queues = [...publishQueues, metricsQueue, authQueue];
    for (const queue of queues) await queue.obliterate({ force: true });
    const keys = await redis.keys('scheduler:*-sweep:*');
    const healthKeys = await redis.keys('scheduler:social-*');
    if (keys.length + healthKeys.length > 0) await redis.del(...keys, ...healthKeys);

    // Controle: numa sub-conta comum, com conta ACTIVE, cada passo enfileira (prova que rodou).
    const ids = await seedTenants(db);
    const userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
    const grant = await db.socialGrant.create({
      data: {
        locationId: ids.locationA1,
        authProvider: 'META_FACEBOOK',
        externalUserId: `pessoa-${randomUUID()}`,
        status: 'ACTIVE',
        accessTokenEnc: cipher.encrypt('token-do-grant'),
        scopes: ['escopo'],
        createdByUserId: userId,
      },
    });
    const control = await db.socialAccount.create({
      data: {
        locationId: ids.locationA1,
        grantId: grant.id,
        platform: 'FACEBOOK',
        authProvider: 'META_FACEBOOK',
        type: 'FACEBOOK_PAGE',
        externalId: `pagina-${randomUUID()}`,
        name: 'Página de controle',
        accessTokenEnc: cipher.encrypt('token-da-pagina'),
        status: 'ACTIVE',
        statusChangedAt: new Date(),
        connectedAt: new Date(),
      },
    });
    const controlPost = await db.post.create({
      data: { locationId: ids.locationA1, caption: 'Controle', createdBy: userId },
    });
    const controlTarget = await db.postTarget.create({
      data: {
        postId: controlPost.id,
        locationId: ids.locationA1,
        accountId: control.id,
        platform: 'FACEBOOK',
        format: 'TEXT',
        status: 'SCHEDULED',
        runAt: new Date(Date.now() + 30_000),
      },
    });

    // Alguém agenda um rascunho da demonstração pela tela: a conta não está ACTIVE, então o
    // dispatcher retém o destino em vez de reservar.
    const draft = await db.postTarget.findFirstOrThrow({ where: { ...where, status: 'DRAFT' } });
    await db.postTarget.update({
      where: { id: draft.id },
      data: { status: 'SCHEDULED', runAt: new Date(Date.now() + 30_000) },
    });
    const before = await db.postTarget.findMany({
      where: { ...where, id: { not: draft.id } },
      select: { id: true, status: true, updatedAt: true },
      orderBy: { id: 'asc' },
    });

    await scheduler.get(Dispatcher).tick();
    // Às 12:00 de São Paulo, depois das 05:00: a verificação diária das contas roda.
    const noon = new Date(`${new Date().toISOString().slice(0, 10)}T15:00:00Z`);
    await scheduler.get(ConnectionsSweepsService).runIfDue(noon);
    await scheduler.get(MetricsSweepService).runIfDue(new Date());

    expect(await jobsOf(queues, DEMO_LOCATION_ID)).toEqual([]);
    expect(
      await db.postTarget.findMany({
        where: { ...where, id: { not: draft.id } },
        select: { id: true, status: true, updatedAt: true },
        orderBy: { id: 'asc' },
      }),
    ).toEqual(before);
    expect(await db.postTarget.findUniqueOrThrow({ where: { id: draft.id } })).toMatchObject({
      status: 'ON_HOLD',
      holdReason: 'ACCOUNT_NEEDS_REAUTH',
      attempt: 0,
    });

    const controlJobs = (await jobsOf(queues, ids.locationA1)).map((j) => j.name).sort();
    expect(controlJobs).toEqual(['account-health', 'collect-account', 'publish'].sort());
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: controlTarget.id } })).status).toBe(
      'QUEUED',
    );

    for (const queue of queues) await queue.obliterate({ force: true });
    await db.postTarget.update({ where: { id: controlTarget.id }, data: { status: 'CANCELED' } });
    // Volta ao estado do seed para os próximos testes.
    await seedDemo(inject('databaseUrl'), { reset: true });
  });

  it('a API de métricas devolve números da demonstração; outra sub-conta não vê nada', async () => {
    const owner = await db.user.findUniqueOrThrow({ where: { email: OWNER } });
    const token = tokenOf(owner.id, SEED_AGENCY_ID, 'OWNER');
    const today = localDate(new Date(), TZ);
    const range = { from: addDays(today, -30), to: today };
    const get = (locationId: string, path: string, query: Record<string, string>, bearer = token) =>
      request(api.getHttpServer())
        .get(`/api/v1/locations/${locationId}${path}`)
        .set('Authorization', `Bearer ${bearer}`)
        .query(query);

    const overview = await get(DEMO_LOCATION_ID, '/metrics/overview', range).expect(200);
    expect(overview.body.kpis.posts.value).toBeGreaterThan(10);
    expect(overview.body.kpis.reach.value).toBeGreaterThan(1000);
    expect(overview.body.kpis.engagement.value).toBeGreaterThan(0);
    expect(overview.body.kpis.followers.value).toBeGreaterThan(10_000);
    expect(overview.body.kpis.followerGrowth.value).toBeGreaterThan(0);
    expect(overview.body.kpis.posts.previous).toBeGreaterThan(0);
    expect(overview.body.freshness.accounts).toHaveLength(4);
    expect(overview.body.freshness.oldestSuccessAt).not.toBeNull();

    const daily = await get(DEMO_LOCATION_ID, '/metrics/daily', range).expect(200);
    expect(daily.body.days).toHaveLength(31);
    expect(daily.body.days.filter((d: { posts: number }) => d.posts > 0).length).toBeGreaterThan(10);
    expect(daily.body.days.some((d: { accountReach: number | null }) => (d.accountReach ?? 0) > 0)).toBe(
      true,
    );

    const posts = await get(DEMO_LOCATION_ID, '/metrics/posts', {
      ...range,
      sort: 'reach',
      order: 'desc',
    }).expect(200);
    expect(posts.body.items.length).toBeGreaterThan(5);
    expect(posts.body.items[0].reach).toBeGreaterThan(0);
    expect(posts.body.items[0].permalink).toMatch(/^https:\/\/exemplo\.invalid\//);
    expect(posts.body.total).toBe(overview.body.kpis.posts.value);

    const calendar = await get(DEMO_LOCATION_ID, '/posts/calendar', {
      from: addDays(today, -20),
      to: addDays(today, 20),
    }).expect(200);
    expect(calendar.body.items.length).toBeGreaterThan(15);

    // Isolamento: a outra sub-conta da agência não vê nada da demonstração.
    const exampleA = await db.location.findFirstOrThrow({
      where: { agencyId: SEED_AGENCY_ID, id: { not: DEMO_LOCATION_ID } },
    });
    const otherOverview = await get(exampleA.id, '/metrics/overview', range).expect(200);
    expect(otherOverview.body.kpis.posts.value).toBe(0);
    expect(otherOverview.body.kpis.followers.value).toBeNull();
    const otherCalendar = await get(exampleA.id, '/posts/calendar', {
      from: addDays(today, -20),
      to: addDays(today, 20),
    }).expect(200);
    expect(otherCalendar.body.items).toEqual([]);

    // MEMBER sem vínculo com a demonstração e usuário de outra agência: 404, como sub-conta inexistente.
    const member = await db.user.findUniqueOrThrow({ where: { email: 'manager@crmsociais.local' } });
    const memberRes = await get(
      DEMO_LOCATION_ID,
      '/metrics/overview',
      range,
      tokenOf(member.id, SEED_AGENCY_ID, 'MEMBER'),
    ).expect(404);
    expect(memberRes.body.error.code).toBe('LOCATION_NOT_FOUND');
    const ids = await seedTenants(db);
    const stranger = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } }))
      .userId;
    await get(DEMO_LOCATION_ID, '/metrics/overview', range, tokenOf(stranger, ids.agencyA, 'MEMBER')).expect(
      404,
    );
  });
});
