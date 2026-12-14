/**
 * Ações em massa (spec 03, tarefa 6, Regra 3): adiar, cancelar e apagar vários posts, cada um na
 * sua transação, com Postgres e RLS reais.
 */
import { randomUUID } from 'node:crypto';
import {
  BULK_FAILURE_MESSAGES,
  BULK_MAX_POSTS,
  type BulkResult,
  type PostTargetStatus,
  RATE_LIMITS,
} from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { PrismaClient, SocialAccountStatus } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let userId: string;
let fb: string;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Horário futuro, já no minuto cheio, fora da janela de 10 min do dispatcher. */
const fromNow = (ms: number) => new Date(Math.floor((Date.now() + ms) / MINUTE) * MINUTE);

async function bulk(body: object, role: 'MANAGER' | 'EDITOR' | 'VIEWER' = 'MANAGER') {
  await db.locationUser.updateMany({ where: { userId, locationId: ids.locationA1 }, data: { role } });
  const token = new JwtService().sign(
    { sub: userId, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
  return request(app.getHttpServer())
    .post(`/api/v1/locations/${ids.locationA1}/posts/bulk`)
    .set('Authorization', `Bearer ${token}`)
    .send(body);
}

async function newAccount(locationId: string, status: SocialAccountStatus = 'ACTIVE') {
  const account = await db.socialAccount.create({
    data: {
      locationId,
      platform: 'FACEBOOK',
      authProvider: 'META_FACEBOOK',
      type: 'FACEBOOK_PAGE',
      externalId: randomUUID(),
      name: 'Página',
      status,
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return account.id;
}

/** Post direto no banco, com um destino; o gatilho deriva `status` e `scheduled_at`. */
async function seedPost({
  status = 'SCHEDULED',
  runAt,
  accountId = fb,
  locationId = ids.locationA1,
  caption = 'Legenda',
}: {
  status?: PostTargetStatus;
  runAt?: Date | null;
  accountId?: string;
  locationId?: string;
  caption?: string;
}) {
  const post = await db.post.create({ data: { locationId, caption, createdBy: userId } });
  await db.postTarget.create({
    data: {
      postId: post.id,
      locationId,
      accountId,
      platform: 'FACEBOOK',
      format: 'TEXT',
      status,
      runAt: runAt === undefined ? (status === 'DRAFT' ? null : fromNow(3 * DAY)) : runAt,
    },
  });
  return post.id;
}

const runAtOf = async (postId: string) =>
  (await db.postTarget.findFirstOrThrow({ where: { postId } })).runAt?.toISOString();
const statusOf = async (postId: string) =>
  (await db.post.findUniqueOrThrow({ where: { id: postId } })).status;
const codesOf = (body: BulkResult) => Object.fromEntries(body.failed.map((f) => [f.postId, f.code]));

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
  fb = await newAccount(ids.locationA1);
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[CMP-10.2] adiar', () => {
  it('[CMP-10.2] adiar 2 dias mantém a hora local atravessando o horário de verão (America/New_York)', async () => {
    await db.location.update({ where: { id: ids.locationA1 }, data: { timezone: 'America/New_York' } });
    // 12/03/2027 10:00 EST (UTC−5); o horário de verão começa em 14/03/2027.
    const forward = await seedPost({ runAt: new Date('2027-03-12T15:00:00Z') });
    // 15/03/2027 10:00 EDT (UTC−4), para trás atravessando a mesma mudança.
    const backward = await seedPost({ runAt: new Date('2027-03-15T14:00:00Z') });

    const res = await bulk({ action: 'SHIFT', postIds: [forward], amount: 2, unit: 'DAYS' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ total: 1, succeeded: 1, failed: [] });
    expect(await runAtOf(forward)).toBe('2027-03-14T14:00:00.000Z');

    const back = await bulk({ action: 'SHIFT', postIds: [backward], amount: -2, unit: 'DAYS' });
    expect(back.body).toEqual({ total: 1, succeeded: 1, failed: [] });
    expect(await runAtOf(backward)).toBe('2027-03-13T15:00:00.000Z');
  });

  it('[CMP-10.2] adiar 3 horas e −30 minutos soma tempo absoluto; o dia pretendido acompanha', async () => {
    const base = fromNow(3 * DAY);
    const post = await seedPost({ runAt: base });

    expect((await bulk({ action: 'SHIFT', postIds: [post], amount: 3, unit: 'HOURS' })).body.succeeded).toBe(
      1,
    );
    expect(await runAtOf(post)).toBe(new Date(base.getTime() + 3 * HOUR).toISOString());

    expect(
      (await bulk({ action: 'SHIFT', postIds: [post], amount: -30, unit: 'MINUTES' })).body.succeeded,
    ).toBe(1);
    const expected = new Date(base.getTime() + 3 * HOUR - 30 * MINUTE);
    expect(await runAtOf(post)).toBe(expected.toISOString());
    const row = await db.post.findUniqueOrThrow({ where: { id: post } });
    expect(row.scheduledAt?.toISOString()).toBe(expected.toISOString());
    expect(row.plannedAt?.toISOString()).toBe(expected.toISOString());
    expect(row.status).toBe('SCHEDULED');
  });

  it('[CMP-10.2] o horário-base é o menor dos destinos; rascunho do mesmo post entra no novo horário', async () => {
    const other = await newAccount(ids.locationA1);
    const third = await newAccount(ids.locationA1);
    const early = fromNow(2 * DAY);
    const post = await seedPost({ runAt: early });
    await db.postTarget.createMany({
      data: [
        {
          postId: post,
          locationId: ids.locationA1,
          accountId: other,
          platform: 'FACEBOOK',
          format: 'TEXT',
          status: 'SCHEDULED',
          runAt: new Date(early.getTime() + 5 * HOUR),
        },
        {
          postId: post,
          locationId: ids.locationA1,
          accountId: third,
          platform: 'FACEBOOK',
          format: 'TEXT',
          status: 'DRAFT',
        },
      ],
    });

    expect((await bulk({ action: 'SHIFT', postIds: [post], amount: 1, unit: 'HOURS' })).body.succeeded).toBe(
      1,
    );
    const targets = await db.postTarget.findMany({ where: { postId: post } });
    const target = new Date(early.getTime() + HOUR).toISOString();
    expect(targets.map((t) => [t.status, t.runAt?.toISOString()])).toEqual(
      targets.map(() => ['SCHEDULED', target]),
    );
  });
});

describe('[CMP-10.4] cada post de forma independente', () => {
  it('[CMP-10.4] adiar: travado, passado, longe demais, conta não ACTIVE e rascunho sem horário falham; os demais mudam', async () => {
    const reauth = await newAccount(ids.locationA1, 'NEEDS_REAUTH');
    const okAt = fromNow(3 * DAY);
    const ok = await seedPost({ runAt: okAt, caption: 'Vai mudar' });
    const lockedPost = await seedPost({ status: 'QUEUED', caption: 'Travado' });
    const past = await seedPost({ runAt: fromNow(12 * HOUR), caption: 'Ficaria no passado' });
    // Já além do teto (gravado direto no banco): um dia para trás ainda fica longe demais.
    const far = await seedPost({ runAt: fromNow(367 * DAY) });
    const inactive = await seedPost({ accountId: reauth });
    const draft = await seedPost({ status: 'DRAFT', caption: 'Rascunho' });
    const ok2 = await seedPost({ runAt: fromNow(5 * DAY) });
    const before = await db.postTarget.findMany({
      where: { postId: { in: [lockedPost, past, far, inactive, draft] } },
      orderBy: { id: 'asc' },
    });

    const res = await bulk({
      action: 'SHIFT',
      postIds: [ok, lockedPost, past, far, inactive, draft, ok2],
      amount: -1,
      unit: 'DAYS',
    });
    expect(res.status).toBe(200);
    const body = res.body as BulkResult;
    expect(body.total).toBe(7);
    expect(body.succeeded).toBe(2);
    expect(codesOf(body)).toEqual({
      [lockedPost]: 'POST_LOCKED',
      [inactive]: 'ACCOUNT_NOT_ACTIVE',
      [draft]: 'POST_NOT_SCHEDULED',
      [far]: 'SCHEDULE_TOO_FAR',
      [past]: 'SCHEDULE_IN_PAST',
    });
    expect(body.failed.find((f) => f.postId === lockedPost)).toEqual({
      postId: lockedPost,
      captionPreview: 'Travado',
      code: 'POST_LOCKED',
      message: BULK_FAILURE_MESSAGES.POST_LOCKED,
    });
    // Na ordem pedida.
    expect(body.failed.map((f) => f.postId)).toEqual([lockedPost, past, far, inactive, draft]);
    // −1 dia em São Paulo (sem horário de verão): 24 h.
    expect(await runAtOf(ok)).toBe(new Date(okAt.getTime() - DAY).toISOString());
    expect(
      await db.postTarget.findMany({
        where: { postId: { in: [lockedPost, past, far, inactive, draft] } },
        orderBy: { id: 'asc' },
      }),
    ).toEqual(before);
  });

  it('[CMP-10.3][CMP-10.4] cancelar em massa aplica a regra individual e pula o post travado', async () => {
    const a = await seedPost({});
    const lockedPost = await seedPost({ status: 'PUBLISHING' });
    const draft = await seedPost({ status: 'DRAFT' });
    const res = await bulk({ action: 'CANCEL', postIds: [a, lockedPost, draft] });
    expect(res.body).toMatchObject({ total: 3, succeeded: 2 });
    expect(codesOf(res.body)).toEqual({ [lockedPost]: 'POST_LOCKED' });
    expect(await statusOf(a)).toBe('CANCELED');
    expect(await statusOf(draft)).toBe('CANCELED');
    expect(await statusOf(lockedPost)).toBe('PUBLISHING');
  });

  it('[CMP-10.3][CMP-10.4] apagar em massa com post não apagável no meio apaga os demais', async () => {
    const draft = await seedPost({ status: 'DRAFT' });
    const scheduled = await seedPost({ caption: 'Ainda agendado' });
    const published = await seedPost({ status: 'PUBLISHED' });
    const canceled = await seedPost({ status: 'CANCELED' });
    const res = await bulk({ action: 'DELETE', postIds: [draft, scheduled, published, canceled] });
    expect(res.body).toMatchObject({ total: 4, succeeded: 3 });
    expect(res.body.failed).toEqual([
      {
        postId: scheduled,
        captionPreview: 'Ainda agendado',
        code: 'POST_NOT_DELETABLE',
        message: BULK_FAILURE_MESSAGES.POST_NOT_DELETABLE,
      },
    ]);
    const rows = await db.post.findMany({ where: { id: { in: [draft, scheduled, published, canceled] } } });
    expect(Object.fromEntries(rows.map((r) => [r.id, r.deletedAt !== null]))).toEqual({
      [draft]: true,
      [scheduled]: false,
      [published]: true,
      [canceled]: true,
    });

    // Apagado de novo: não existe mais.
    const again = await bulk({ action: 'DELETE', postIds: [draft] });
    expect(codesOf(again.body)).toEqual({ [draft]: 'POST_NOT_FOUND' });
  });

  it('[CMP-10.4][CMP-NF4] id de outra sub-conta → POST_NOT_FOUND na linha, sem revelar a legenda; B intacto', async () => {
    const otherAccount = await newAccount(ids.locationB1);
    const ofB = await seedPost({
      locationId: ids.locationB1,
      accountId: otherAccount,
      caption: 'Segredo de B',
    });
    const ofA2 = await seedPost({
      locationId: ids.locationA2,
      accountId: await newAccount(ids.locationA2),
      caption: 'Segredo de A2',
    });
    const mine = await seedPost({});
    const snapshot = async () => ({
      posts: await db.post.findMany({ where: { id: { in: [ofB, ofA2] } }, orderBy: { id: 'asc' } }),
      targets: await db.postTarget.findMany({
        where: { postId: { in: [ofB, ofA2] } },
        orderBy: { id: 'asc' },
      }),
    });
    const before = await snapshot();

    for (const body of [
      { action: 'SHIFT', amount: 1, unit: 'HOURS' },
      { action: 'CANCEL' },
      { action: 'DELETE' },
    ]) {
      const res = await bulk({ ...body, postIds: [ofB, ofA2, mine] });
      expect(res.status).toBe(200);
      expect(res.body.failed.filter((f: { postId: string }) => f.postId !== mine)).toEqual(
        [ofB, ofA2].map((postId) => ({
          postId,
          captionPreview: '',
          code: 'POST_NOT_FOUND',
          message: BULK_FAILURE_MESSAGES.POST_NOT_FOUND,
        })),
      );
    }
    expect(await snapshot()).toEqual(before);
    expect((await db.post.findUniqueOrThrow({ where: { id: mine } })).deletedAt).not.toBeNull();
  });
});

describe('[CMP-10.5] teto', () => {
  it('[CMP-10.5] 501 ids → 422 BULK_TOO_LARGE e nada muda', async () => {
    const real = await seedPost({});
    const postIds = [real, ...Array.from({ length: BULK_MAX_POSTS }, () => randomUUID())];
    const res = await bulk({ action: 'CANCEL', postIds });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('BULK_TOO_LARGE');
    expect(await statusOf(real)).toBe('SCHEDULED');
    expect(
      await db.auditLog.count({ where: { locationId: ids.locationA1, action: { startsWith: 'post.' } } }),
    ).toBe(0);
  });

  it('[CMP-10.5] id repetido conta uma vez (500 distintos passam)', async () => {
    const post = await seedPost({});
    const res = await bulk({ action: 'CANCEL', postIds: [post, post, post] });
    expect(res.body).toEqual({ total: 1, succeeded: 1, failed: [] });

    const many = [post, ...Array.from({ length: BULK_MAX_POSTS - 1 }, () => randomUUID())];
    const full = await bulk({ action: 'CANCEL', postIds: [...many, post] });
    expect(full.status).toBe(200);
    expect(full.body.total).toBe(BULK_MAX_POSTS);
  });
});

describe('[CMP-10.6] auditoria', () => {
  it('[CMP-10.6] cada post alterado com bulkId e a linha post.bulk_action com usuário, ação e contagens', async () => {
    const a = await seedPost({});
    const b = await seedPost({});
    const lockedPost = await seedPost({ status: 'QUEUED' });
    const draft = await seedPost({ status: 'DRAFT' });

    await bulk({ action: 'SHIFT', postIds: [a, b, lockedPost, draft], amount: 2, unit: 'HOURS' });
    const logs = await db.auditLog.findMany({
      where: { locationId: ids.locationA1 },
      orderBy: { createdAt: 'asc' },
    });
    const perPost = logs.filter((l) => l.action === 'post.rescheduled');
    const [summary, ...more] = logs.filter((l) => l.action === 'post.bulk_action');
    expect(more).toEqual([]);
    expect(summary).toMatchObject({ userId, agencyId: ids.agencyA, entity: 'post', entityId: null });
    const data = summary!.data as Record<string, unknown>;
    expect(data).toEqual({
      bulkId: expect.any(String),
      action: 'SHIFT',
      shift: { amount: 2, unit: 'HOURS' },
      total: 4,
      succeeded: 2,
      failed: { POST_LOCKED: 1, POST_NOT_SCHEDULED: 1 },
    });
    expect(perPost.map((l) => l.entityId).sort()).toEqual([a, b].sort());
    for (const log of perPost) {
      expect(log.userId).toBe(userId);
      expect(log.data).toMatchObject({ bulkId: data.bulkId, at: expect.any(String) });
    }

    await bulk({ action: 'CANCEL', postIds: [a] });
    await bulk({ action: 'DELETE', postIds: [a] });
    const later = await db.auditLog.findMany({
      where: {
        locationId: ids.locationA1,
        action: { in: ['post.canceled', 'post.deleted', 'post.bulk_action'] },
      },
      orderBy: { createdAt: 'asc' },
    });
    const bulkIds = later
      .filter((l) => l.action === 'post.bulk_action')
      .map((l) => (l.data as { bulkId: string }).bulkId);
    expect(later.find((l) => l.action === 'post.canceled')!.data).toMatchObject({ bulkId: bulkIds[1] });
    expect(later.find((l) => l.action === 'post.deleted')!.data).toMatchObject({ bulkId: bulkIds[2] });
    expect(
      later.filter((l) => l.action === 'post.bulk_action').map((l) => (l.data as { action: string }).action),
    ).toEqual(['SHIFT', 'CANCEL', 'DELETE']);
  });
});

describe('[CMP-10.7] permissão', () => {
  it.each(['EDITOR', 'VIEWER'] as const)('[CMP-10.7] %s → 403 FORBIDDEN e nada muda', async (role) => {
    const post = await seedPost({});
    for (const body of [
      { action: 'SHIFT', amount: 1, unit: 'DAYS' },
      { action: 'CANCEL' },
      { action: 'DELETE' },
    ]) {
      const res = await bulk({ ...body, postIds: [post] }, role);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
    expect(await statusOf(post)).toBe('SCHEDULED');
  });
});

describe('[CMP-NF4] limite e desempenho', () => {
  it('[CMP-NF4] posts_bulk: o 11º pedido no minuto → 429 RATE_LIMITED', async () => {
    const { limit } = RATE_LIMITS.posts_bulk;
    for (let i = 0; i < limit; i++) {
      expect((await bulk({ action: 'CANCEL', postIds: [randomUUID()] })).status).toBe(200);
    }
    const res = await bulk({ action: 'CANCEL', postIds: [randomUUID()] });
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('[CMP-10.2][CMP-NF4] adiar 500 posts em até 15 s', { timeout: 60_000 }, async () => {
    const postIds = Array.from({ length: BULK_MAX_POSTS }, () => randomUUID());
    const base = fromNow(3 * DAY);
    await db.post.createMany({
      data: postIds.map((id, i) => ({
        id,
        locationId: ids.locationA1,
        caption: `Post ${i}`,
        createdBy: userId,
      })),
    });
    await db.postTarget.createMany({
      data: postIds.map((postId, i) => ({
        postId,
        locationId: ids.locationA1,
        accountId: fb,
        platform: 'FACEBOOK' as const,
        format: 'TEXT' as const,
        status: 'SCHEDULED' as const,
        runAt: new Date(base.getTime() + i * MINUTE),
      })),
    });

    const started = performance.now();
    const res = await bulk({ action: 'SHIFT', postIds, amount: 1, unit: 'DAYS' });
    const elapsed = performance.now() - started;
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ total: BULK_MAX_POSTS, succeeded: BULK_MAX_POSTS, failed: [] });
    expect(elapsed, `${Math.round(elapsed)} ms`).toBeLessThanOrEqual(15_000);
    expect(await runAtOf(postIds[499]!)).toBe(new Date(base.getTime() + 499 * MINUTE + DAY).toISOString());
  });
});
