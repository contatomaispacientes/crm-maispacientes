/**
 * Melhor horário (spec 06, tarefa 3): histórico × padrão da rede, horas ocupadas, um por dia,
 * isolamento, permissão, limite e volume, com Postgres e RLS reais. Fuso da sub-conta:
 * America/Sao_Paulo (padrão do seed).
 */
import { randomUUID } from 'node:crypto';
import {
  BEST_TIME_LEAD_MINUTES,
  type BestTimesResponse,
  DEFAULT_BEST_TIMES,
  fromZonedParts,
  isoWeekdayFromJs,
  zonedParts,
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

const TZ = 'America/Sao_Paulo';
const DAY = 86_400_000;
const HOUR = 3_600_000;

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let userId: string;
let userB: string;
let ig: string;
let fb: string;

async function as(role: 'MANAGER' | 'EDITOR' | 'VIEWER' = 'MANAGER', locationId = ids.locationA1) {
  await db.locationUser.updateMany({ where: { userId, locationId: ids.locationA1 }, data: { role } });
  const token = new JwtService().sign(
    { sub: userId, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
  return (accountIds: string[]) =>
    request(app.getHttpServer())
      .get(`/api/v1/locations/${locationId}/best-times`)
      .set('Authorization', `Bearer ${token}`)
      .query({ accountIds: accountIds.join(',') });
}

async function newAccount(locationId: string, platform: SocialPlatform) {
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
      name: `Conta ${platform}`,
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  platforms.set(account.id, platform);
  return account.id;
}

const platforms = new Map<string, SocialPlatform>();

/** Instante de `daysAgo` dias atrás, na hora local `hour` do fuso da sub-conta. */
function localAt(daysAgo: number, hour: number) {
  const parts = zonedParts(Date.now() - daysAgo * DAY, TZ);
  return fromZonedParts({ ...parts, hour, minute: 0 }, TZ);
}

interface Seed {
  accountId: string;
  at: Date;
  status?: 'PUBLISHED' | 'SCHEDULED' | 'FAILED' | 'CANCELED';
  reach?: number | null;
  /** Rede sem alcance (TikTok, YouTube): grava só as visualizações, com o alcance nulo. */
  views?: number;
  likes?: number;
  deleted?: boolean;
  template?: boolean;
  locationId?: string;
}

/** Destino direto no banco; publicado ganha `post_metrics` quando `reach` não é `null`. */
async function seed(s: Seed) {
  const locationId = s.locationId ?? ids.locationA1;
  const status = s.status ?? 'PUBLISHED';
  const post = await db.post.create({
    data: {
      locationId,
      caption: 'Legenda',
      createdBy: locationId === ids.locationB1 ? userB : userId,
      ...(s.deleted && { deletedAt: new Date() }),
      ...(s.template && { isSeriesTemplate: true }),
    },
  });
  const target = await db.postTarget.create({
    data: {
      postId: post.id,
      locationId,
      accountId: s.accountId,
      platform: platforms.get(s.accountId)!,
      format: 'PHOTO',
      status,
      runAt: s.at,
      publishedAt: status === 'PUBLISHED' ? s.at : null,
    },
  });
  if (status === 'PUBLISHED' && (s.reach !== null || s.views !== undefined)) {
    await db.postMetric.create({
      data: {
        targetId: target.id,
        locationId,
        stage: 'T24H',
        collectedAt: new Date(s.at.getTime() + 24 * HOUR),
        reach: s.views !== undefined ? null : (s.reach ?? 100),
        views: s.views ?? null,
        likes: s.likes ?? 10,
        comments: 1,
        shares: 0,
        saves: 0,
      },
    });
  }
  return target.id;
}

/** 28 dias com post às 15h (taxa alta) e 10 às 9h (taxa baixa): 38 amostras, pico às 15h. */
async function seedHistory(accountId = ig) {
  for (let d = 1; d <= 28; d++) await seed({ accountId, at: localAt(d, 15), reach: 100, likes: 30 });
  for (let d = 1; d <= 10; d++) await seed({ accountId, at: localAt(d, 9), reach: 100, likes: 1 });
}

const local = (iso: string) => zonedParts(new Date(iso), TZ);
const dayOf = (iso: string) => {
  const p = local(iso);
  return `${p.year}-${p.month}-${p.day}`;
};

function expectValidSlots(body: BestTimesResponse) {
  const from = Date.now() + BEST_TIME_LEAD_MINUTES * 60_000 - 5_000;
  for (const { at } of body.slots) {
    expect(Date.parse(at)).toBeGreaterThanOrEqual(from);
    expect(Date.parse(at)).toBeLessThanOrEqual(Date.now() + 8 * DAY);
    expect(local(at).minute).toBe(0);
  }
  const sorted = [...body.slots].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  expect(body.slots).toEqual(sorted);
  expect(new Set(body.slots.map((s) => dayOf(s.at))).size).toBe(body.slots.length);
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

describe('[LOP-01] melhor horário', () => {
  it('[LOP-01.1][LOP-01.3][LOP-01.4] ≥ 20 posts com alcance → HISTORY e 3 sugestões na hora boa, uma por dia', async () => {
    await seedHistory();
    const res = await (await as())([ig]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body as BestTimesResponse;
    expect(body.accounts).toEqual([{ accountId: ig, source: 'HISTORY', postCount: 38 }]);
    expect(body.slots).toHaveLength(3);
    for (const { at } of body.slots) expect(local(at).hour).toBe(15);
    expectValidSlots(body);
  });

  it('[LOP-01.2][LOP-01.4] < 20 posts com alcance na janela → DEFAULT; fora da janela, sem alcance, apagado, modelo e falha não contam', async () => {
    for (let d = 1; d <= 19; d++) await seed({ accountId: ig, at: localAt(d, 15), reach: 100, likes: 30 });
    // Nada disto conta: 100 dias atrás, alcance 0, sem coleta, apagado, modelo de série e falha.
    for (let d = 1; d <= 3; d++) {
      await seed({ accountId: ig, at: localAt(90 + d, 15) });
      await seed({ accountId: ig, at: localAt(d, 15), reach: 0 });
      await seed({ accountId: ig, at: localAt(d, 15), reach: null });
      await seed({ accountId: ig, at: localAt(d, 15), deleted: true });
      await seed({ accountId: ig, at: localAt(d, 15), template: true });
      await seed({ accountId: ig, at: localAt(d, 15), status: 'FAILED' });
    }
    const res = await (await as())([ig]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body as BestTimesResponse;
    expect(body.accounts).toEqual([{ accountId: ig, source: 'DEFAULT', postCount: 19 }]);
    expect(body.slots).toHaveLength(3);
    for (const { at } of body.slots) {
      const p = local(at);
      // Padrão do Instagram: nota 1 só nas horas citadas.
      expect(DEFAULT_BEST_TIMES.INSTAGRAM[isoWeekdayFromJs(p.weekday) - 1]![p.hour]).toBe(1);
    }
    expectValidSlots(body);
  });

  it('[LOP-01.2][LOP-01.4] rede sem coleta (TikTok) usa o padrão; a base vem por conta, na ordem pedida', async () => {
    await seedHistory();
    const tiktok = await newAccount(ids.locationA1, 'TIKTOK');
    const res = await (await as())([tiktok, ig]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body as BestTimesResponse;
    expect(body.accounts).toEqual([
      { accountId: tiktok, source: 'DEFAULT', postCount: 0 },
      { accountId: ig, source: 'HISTORY', postCount: 38 },
    ]);
    expect(body.slots).toHaveLength(3);
    expectValidSlots(body);
  });

  it('[MTY-03.3] TikTok e YouTube com histórico pelas visualizações → HISTORY; sem visualizações não conta', async () => {
    const tiktok = await newAccount(ids.locationA1, 'TIKTOK');
    const youtube = await newAccount(ids.locationA1, 'YOUTUBE');
    for (let d = 1; d <= 24; d++)
      await seed({ accountId: tiktok, at: localAt(d, 18), views: 200, likes: 40 });
    for (let d = 1; d <= 6; d++) await seed({ accountId: tiktok, at: localAt(d, 8), views: 200, likes: 1 });
    // Sem alcance nem visualizações: sem base, fora da amostra.
    for (let d = 1; d <= 5; d++) await seed({ accountId: tiktok, at: localAt(d, 12), views: 0 });
    // YouTube com poucos vídeos com base continua no padrão da rede.
    for (let d = 1; d <= 5; d++) await seed({ accountId: youtube, at: localAt(d, 18), views: 50 });

    const res = await (await as())([tiktok, youtube]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body as BestTimesResponse;
    expect(body.accounts).toEqual([
      { accountId: tiktok, source: 'HISTORY', postCount: 30 },
      { accountId: youtube, source: 'DEFAULT', postCount: 5 },
    ]);
    expect(body.slots).toHaveLength(3);
    expectValidSlots(body);

    const only = (await (await as())([tiktok])).body as BestTimesResponse;
    for (const { at } of only.slots) expect(local(at).hour).toBe(18);
  });

  it('[LOP-01.3] hora com post agendado de uma das contas sai; cancelado, apagado e conta não pedida não ocupam', async () => {
    // Padrão do TikTok (notas exatas, sem empate por arredondamento): 18h a 21h todo dia.
    const tk1 = await newAccount(ids.locationA1, 'TIKTOK');
    const tk2 = await newAccount(ids.locationA1, 'TIKTOK');
    const other = await newAccount(ids.locationA1, 'TIKTOK');
    const api = await as();
    const first = (await api([tk1, tk2])).body as BestTimesResponse;
    expect(first.slots).toHaveLength(3);
    const [s1, s2, s3] = first.slots.map((s) => new Date(s.at));
    await seed({ accountId: tk2, at: new Date(s1!.getTime() + 10 * 60_000), status: 'SCHEDULED' });
    await seed({ accountId: tk1, at: s2!, status: 'CANCELED' });
    await seed({ accountId: tk1, at: s3!, status: 'SCHEDULED', deleted: true });
    await seed({ accountId: other, at: s3!, status: 'SCHEDULED' });

    const second = (await api([tk1, tk2])).body as BestTimesResponse;
    const at = second.slots.map((s) => s.at);
    expect(at).not.toContain(s1!.toISOString());
    expect(at).toContain(s2!.toISOString());
    expect(at).toContain(s3!.toISOString());
    expect(second.slots).toHaveLength(3);
    // A hora ocupada dá lugar à próxima boa do mesmo dia (se ainda houver uma de nota 1 nele).
    const replacement = at.find((slot) => slot !== s2!.toISOString() && slot !== s3!.toISOString())!;
    if (local(s1!.toISOString()).hour < 21) {
      expect(dayOf(replacement)).toBe(dayOf(s1!.toISOString()));
      expect(local(replacement).hour).toBe(local(s1!.toISOString()).hour + 1);
    }
    expectValidSlots(second);
  });

  it('[LOP-01.3] com as 15h de todos os dias ocupadas, a sugestão vai para a hora seguinte e segue uma por dia', async () => {
    await seedHistory();
    for (let d = 0; d <= 8; d++) {
      const parts = zonedParts(Date.now() + d * DAY, TZ);
      await seed({
        accountId: ig,
        at: fromZonedParts({ ...parts, hour: 15, minute: 0 }, TZ),
        status: 'SCHEDULED',
      });
    }
    const body = (await (await as())([ig])).body as BestTimesResponse;
    expect(body.slots).toHaveLength(3);
    for (const { at } of body.slots) expect([14, 16]).toContain(local(at).hour);
    expectValidSlots(body);
  });
});

describe('[LOP-05] acesso, isolamento e limite', () => {
  it('[LOP-05.1] VIEWER (POSTS_VIEW) recebe as sugestões', async () => {
    const res = await (await as('VIEWER'))([ig]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  it('[LOP-05.2] conta de outra sub-conta (mesma agência ou outra) ou inexistente → 404 SOCIAL_ACCOUNT_NOT_FOUND', async () => {
    const igA2 = await newAccount(ids.locationA2, 'INSTAGRAM');
    const igB1 = await newAccount(ids.locationB1, 'INSTAGRAM');
    const api = await as();
    for (const accountIds of [[igA2], [ig, igB1], [randomUUID()]]) {
      const res = await api(accountIds);
      expect(res.status, JSON.stringify(accountIds)).toBe(404);
      expect(res.body.error.code).toBe('SOCIAL_ACCOUNT_NOT_FOUND');
    }
  });

  it('[LOP-05.2] histórico e horas ocupadas de outra sub-conta não entram na conta', async () => {
    const igB1 = await newAccount(ids.locationB1, 'INSTAGRAM');
    for (let d = 1; d <= 25; d++) {
      await seed({ accountId: igB1, at: localAt(d, 15), reach: 100, likes: 30, locationId: ids.locationB1 });
    }
    const body = (await (await as())([ig])).body as BestTimesResponse;
    expect(body.accounts).toEqual([{ accountId: ig, source: 'DEFAULT', postCount: 0 }]);
  });

  it('[LOP-05.3] metrics_read: a 121ª consulta no minuto → 429 RATE_LIMITED com Retry-After', async () => {
    const api = await as();
    for (let i = 0; i < 120; i++) expect((await api([ig])).status).toBe(200);
    const res = await api([ig]);
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('[LOP-01.3] sem contas, com mais de 25 ou repetidas → 400 VALIDATION_ERROR', async () => {
    const api = await as();
    for (const accountIds of [[], Array.from({ length: 26 }, () => randomUUID()), [ig, ig]]) {
      const res = await api(accountIds);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });
});

describe('[LOP-NF1] volume', () => {
  it('[LOP-NF1] 3 contas e 1.000 destinos publicados na janela: p95 ≤ 300 ms', async () => {
    const accounts = [ig, fb, await newAccount(ids.locationA1, 'INSTAGRAM')];
    const platform = new Map([
      [accounts[0]!, 'INSTAGRAM' as const],
      [accounts[1]!, 'FACEBOOK' as const],
      [accounts[2]!, 'INSTAGRAM' as const],
    ]);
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
        const accountId = accounts[i % 3]!;
        const at = new Date(Date.now() - (1 + (i % 88)) * DAY - (i % 24) * HOUR);
        return {
          id,
          postId: postIds[i]!,
          locationId: ids.locationA1,
          accountId,
          platform: platform.get(accountId)!,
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
        reach: 100 + i,
        likes: i % 50,
        comments: i % 7,
        shares: i % 5,
        saves: i % 3,
      })),
    });
    // Em produção o autovacuum mantém as estatísticas; aqui a carga em lote acabou de entrar.
    await db.$executeRaw`ANALYZE posts, post_targets, post_metrics`;
    const api = await as();
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      const res = await api(accounts);
      times.push(performance.now() - t0);
      expect(res.status).toBe(200);
      if (i === 0) {
        const body = res.body as BestTimesResponse;
        expect(body.accounts.map((a) => a.source)).toEqual(['HISTORY', 'HISTORY', 'HISTORY']);
        expect(body.accounts.reduce((sum, a) => sum + a.postCount, 0)).toBe(1000);
        expect(body.slots).toHaveLength(3);
      }
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.ceil(times.length * 0.95) - 1]!;
    expect(p95).toBeLessThanOrEqual(300);
  });
});
