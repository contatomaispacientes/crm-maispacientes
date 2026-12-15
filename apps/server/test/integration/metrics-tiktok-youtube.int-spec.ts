/**
 * Coleta de métricas de TikTok e YouTube (spec 10, tarefa 4), com Postgres, RLS e Redis reais, o
 * worker e o scheduler (sweep) e o adapter de métricas falso: marcos do post com as métricas que a
 * rede não oferece nulas, erros da spec 04 nas duas redes, TikTok privado, coleta diária pela janela
 * do adapter (TikTok 0 = só seguidores; YouTube 3 dias) e a meta MET-NF2 estendida (MTY-NF3).
 */
import { randomUUID } from 'node:crypto';
import { localDate, type MetricStage } from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplicationContext } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import Redis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createScheduler, createWorker } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { FakeInsights } from '../../src/integrations/social/insights/fake.insights';
import { InsightsRegistry } from '../../src/integrations/social/insights/insights-registry';
import {
  addDays,
  InsightsTargetGoneError,
  lastCompleteMetaDays,
  metaDate,
} from '../../src/integrations/social/insights/social-insights';
import { TikTokInsights } from '../../src/integrations/social/insights/tiktok.insights';
import { METRICS_QUEUE, type MetricsJob } from '../../src/modules/metrics/metrics-queue';
import { MetricsProcessor } from '../../src/modules/metrics/metrics.processor';
import { MetricsSweepService } from '../../src/modules/scheduling/metrics-sweep';
import { LOCK_KEY } from '../../src/modules/scheduling/scheduler-keys';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TZ = 'America/Sao_Paulo';
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });

type Platform = 'TIKTOK' | 'YOUTUBE';

let db: PrismaClient;
let redis: Redis;
let scheduler: INestApplicationContext;
let worker: INestApplicationContext;
let queue: Queue<MetricsJob>;
let tt: FakeInsights;
let yt: FakeInsights;
let ids: TenantFixture;
let userId: string;
let ttAccount: string;
let ytAccount: string;

const ago = (ms: number) => new Date(Date.now() - ms);
const metric = (targetId: string) => db.postMetric.findUnique({ where: { targetId } });
const snapshots = (targetId: string) => db.postMetricSnapshot.findMany({ where: { targetId } });
const sync = (accountId: string) => db.metricSync.findUnique({ where: { accountId } });
const account = (id: string) => db.socialAccount.findUniqueOrThrow({ where: { id } });
const dailyRows = async (accountId: string) =>
  new Map(
    (await db.accountMetricsDaily.findMany({ where: { accountId } })).map((r) => [
      r.date.toISOString().slice(0, 10),
      r,
    ]),
  );

const processor = () => worker.get(MetricsProcessor);
const collectPost = (targetId: string, stage: MetricStage) =>
  processor().process({
    id: randomUUID(),
    name: 'collect-post',
    data: { agencyId: ids.agencyA, locationId: ids.locationA1, targetId, stage },
  } as Job<MetricsJob>);
const collectAccount = (accountId: string) =>
  processor().process({
    id: randomUUID(),
    name: 'collect-account',
    data: { agencyId: ids.agencyA, locationId: ids.locationA1, accountId },
  } as Job<MetricsJob>);

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean, timeoutMs = 30_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (ok(value) || Date.now() > until) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Um ciclo novo do sweep (a marca de 5 min no Redis é apagada). */
async function sweepNow(): Promise<void> {
  const keys = await redis.keys('scheduler:metrics-sweep:*');
  if (keys.length > 0) await redis.del(...keys);
  await scheduler.get(MetricsSweepService).runIfDue(new Date());
}

/** Fila vazia: o worker processou tudo o que o sweep enfileirou. */
const drained = () =>
  waitFor(
    () => queue.getJobCounts('waiting', 'active', 'delayed'),
    (c) => c.waiting! + c.active! + c.delayed! === 0,
  );

async function newAccount(platform: Platform) {
  const provider = platform === 'TIKTOK' ? 'TIKTOK' : 'GOOGLE';
  const grant = await db.socialGrant.create({
    data: {
      locationId: ids.locationA1,
      authProvider: provider,
      externalUserId: `pessoa-${randomUUID()}`,
      status: 'ACTIVE',
      accessTokenEnc: cipher.encrypt('token-secreto-do-grant'),
      refreshTokenEnc: cipher.encrypt('refresh-secreto'),
      // Longe da janela de renovação: a coleta usa o token como está.
      accessExpiresAt: new Date(Date.now() + 30 * 24 * HOUR),
      scopes: platform === 'TIKTOK' ? ['video.list', 'user.info.stats'] : ['youtube.readonly'],
      createdByUserId: userId,
    },
  });
  const row = await db.socialAccount.create({
    data: {
      locationId: ids.locationA1,
      grantId: grant.id,
      platform,
      authProvider: provider,
      type: platform === 'TIKTOK' ? 'TIKTOK_PROFILE' : 'YOUTUBE_CHANNEL',
      externalId: `conta-${randomUUID()}`,
      name: `Conta ${platform}`,
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return row.id;
}

/** Destino publicado pelo sistema há `age` ms. */
async function seedPublished(
  platform: Platform,
  age = 2 * HOUR,
  externalId = `${Date.now()}${Math.random()}`,
) {
  const post = await db.post.create({
    data: { locationId: ids.locationA1, caption: 'Legenda', createdBy: userId },
  });
  return db.postTarget.create({
    data: {
      postId: post.id,
      locationId: ids.locationA1,
      accountId: platform === 'TIKTOK' ? ttAccount : ytAccount,
      platform,
      format: 'VIDEO',
      status: 'PUBLISHED',
      attempt: 1,
      runAt: ago(age + MINUTE),
      publishedAt: ago(age),
      externalId: externalId.replace('.', ''),
    },
  });
}

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  Object.assign(process.env, testEnv());
  // Outra instância tem a trava: o laço do scheduler não varre sozinho; o teste chama o sweep.
  await redis.set(LOCK_KEY, 'outra-instancia', 'PX', 10 * 60_000);
  scheduler = await createScheduler();
  worker = await createWorker();
  queue = worker.get<Queue<MetricsJob>>(getQueueToken(METRICS_QUEUE));
});

beforeEach(async () => {
  // O sweep varre todas as sub-contas: as contas deixadas pelos outros arquivos ficam de fora.
  await db.socialAccount.updateMany({
    where: { status: 'ACTIVE' },
    data: { status: 'NEEDS_REAUTH', statusReason: 'AUTH_ERROR' },
  });
  await queue.obliterate({ force: true });
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  ttAccount = await newAccount('TIKTOK');
  ytAccount = await newAccount('YOUTUBE');
  const registry = worker.get(InsightsRegistry);
  tt = registry.get('TIKTOK') as FakeInsights;
  yt = registry.get('YOUTUBE') as FakeInsights;
  tt.reset();
  yt.reset();
});

afterAll(async () => {
  await queue.obliterate({ force: true });
  await redis.del(LOCK_KEY);
  await worker.close();
  await scheduler.close();
  redis.disconnect();
  await db.$disconnect();
});

describe('[MTY-01] coleta do post do TikTok e do YouTube', () => {
  it('[MTY-01.1][MTY-01.2] TikTok: T+1h grava views, curtidas, comentários e compartilhamentos; alcance e salvamentos nulos', async () => {
    const row = await seedPublished('TIKTOK');
    tt.postValues.set(row.externalId!, {
      views: 5000,
      reach: null,
      likes: 300,
      comments: 20,
      shares: 15,
      saves: null,
    });
    expect(await collectPost(row.id, 'T1H')).toBe('COLLECTED');
    expect(tt.postCalls).toEqual([{ accountId: ttAccount, externalPostId: row.externalId, format: 'VIDEO' }]);
    expect(await metric(row.id)).toMatchObject({
      stage: 'T1H',
      views: 5000,
      reach: null,
      likes: 300,
      comments: 20,
      shares: 15,
      saves: null,
      done: false,
    });
    expect(await snapshots(row.id)).toHaveLength(1);
    expect((await sync(ttAccount))?.lastSuccessAt).toBeInstanceOf(Date);
  });

  it('[MTY-01.1][MTY-01.2] YouTube: T+24h e T+7d; compartilhamentos nulos; T+7d encerra', async () => {
    const row = await seedPublished('YOUTUBE', 25 * HOUR);
    yt.postValues.set(row.externalId!, {
      views: 800,
      reach: null,
      likes: 40,
      comments: 6,
      shares: null,
      saves: null,
    });
    expect(await collectPost(row.id, 'T24H')).toBe('COLLECTED');
    expect(await metric(row.id)).toMatchObject({ stage: 'T24H', views: 800, shares: null, done: false });

    await db.postTarget.update({ where: { id: row.id }, data: { publishedAt: ago(7 * 24 * HOUR + HOUR) } });
    expect(await collectPost(row.id, 'T7D')).toBe('COLLECTED');
    expect(await metric(row.id)).toMatchObject({ stage: 'T7D', done: true });
    expect(await snapshots(row.id)).toHaveLength(2);
  });

  it('[MTY-01.1] erros da spec 04: temporário espera, permissão não reconecta, token recusado marca NEEDS_REAUTH', async () => {
    const a = await seedPublished('TIKTOK');
    tt.willPost({ type: 'temporary', kind: 'RATE_LIMITED' });
    expect(await collectPost(a.id, 'T1H')).toBe('RETRY');
    expect(await metric(a.id)).toMatchObject({ failures: 1, lastError: 'RATE_LIMITED', stage: null });

    const b = await seedPublished('YOUTUBE');
    yt.willPost({ type: 'permission' });
    expect(await collectPost(b.id, 'T1H')).toBe('PERMISSION_MISSING');
    expect((await account(ytAccount)).status).toBe('ACTIVE');
    expect((await sync(ytAccount))?.lastError).toBe('PERMISSION_MISSING');

    const c = await seedPublished('TIKTOK');
    tt.willPost({ type: 'auth', reason: 'TOKEN_REVOKED' });
    expect(await collectPost(c.id, 'T1H')).toBe('NEEDS_REAUTH');
    expect(await account(ttAccount)).toMatchObject({ status: 'NEEDS_REAUTH', statusReason: 'TOKEN_REVOKED' });
  });

  it('[MTY-01.4] TikTok privado: o adapter não chama a rede; o destino encerra sem marco e sai do sweep', async () => {
    // O adapter real reconhece o `publish_id` pelo formato e não faz chamada (a rede está bloqueada).
    await expect(
      new TikTokInsights().postMetrics(
        { accountId: ttAccount, externalId: 'open-id', accessToken: 'x' },
        'v_pub_file~v2-1.7340',
        'VIDEO',
      ),
    ).rejects.toBeInstanceOf(InsightsTargetGoneError);

    const row = await seedPublished('TIKTOK', 2 * HOUR, 'v_pub_file~v2-1.7340');
    tt.willPost({ type: 'gone' });
    expect(await collectPost(row.id, 'T1H')).toBe('GONE');
    expect(await metric(row.id)).toMatchObject({ done: true, stage: null, nextAttemptAt: null });
    expect(await snapshots(row.id)).toEqual([]);

    await sweepNow();
    await drained();
    expect(tt.postCalls).toHaveLength(1);
  });
});

describe('[MTY-02] coleta diária da conta', () => {
  it('[MTY-02.1][MTY-02.2] TikTok (janela 0): pede só os seguidores, uma linha no dia local, sem duplicar', async () => {
    const before = new Date();
    tt.followers.set(ttAccount, 4321);
    expect(await collectAccount(ttAccount)).toBe('COLLECTED');
    expect(tt.dailyWindowDays).toBe(0);
    expect(tt.accountCalls).toHaveLength(1);
    const { since, until } = tt.accountCalls[0]!;
    // Janela vazia: nenhum dia pedido, mas a chamada acontece para os seguidores.
    expect(since).toEqual(until);
    expect({ since, until }).toEqual(lastCompleteMetaDays(before, 0));

    const rows = await dailyRows(ttAccount);
    expect([...rows.keys()]).toEqual([localDate(before, TZ)]);
    expect(rows.get(localDate(before, TZ))).toMatchObject({ followers: 4321, reach: null, views: null });

    await db.metricSync.update({ where: { accountId: ttAccount }, data: { nextRunAt: ago(MINUTE) } });
    tt.followers.set(ttAccount, 4330);
    expect(await collectAccount(ttAccount)).toBe('COLLECTED');
    const again = await dailyRows(ttAccount);
    expect(again.size).toBe(1);
    expect(again.get(localDate(before, TZ))?.followers).toBe(4330);
  });

  it('[MTY-02.1][MTY-02.2] YouTube (janela 3): inscritos no dia local e visualizações dos três dias da rede', async () => {
    const before = new Date();
    yt.followers.set(ytAccount, 1200);
    yt.dayValues = { reach: null, views: 350 };
    expect(await collectAccount(ytAccount)).toBe('COLLECTED');
    const window = lastCompleteMetaDays(before, 3);
    expect(yt.accountCalls[0]).toMatchObject({ accountId: ytAccount, ...window });

    const rows = await dailyRows(ytAccount);
    expect(rows.get(localDate(before, TZ))?.followers).toBe(1200);
    const first = metaDate(window.since);
    for (const date of [first, addDays(first, 1), addDays(first, 2)]) {
      expect(rows.get(date), date).toMatchObject({ reach: null, views: 350 });
    }
    expect((await sync(ytAccount))?.lastError).toBeNull();
  });

  it('[MTY-02.2] erros da conta: temporário espera; permissão registra sem reconectar', async () => {
    yt.willAccount({ type: 'temporary' });
    expect(await collectAccount(ytAccount)).toBe('RETRY');
    expect(await sync(ytAccount)).toMatchObject({ failures: 1, lastError: 'TEMPORARY' });

    tt.willAccount({ type: 'permission' });
    expect(await collectAccount(ttAccount)).toBe('PERMISSION_MISSING');
    expect((await account(ttAccount)).status).toBe('ACTIVE');
    expect((await sync(ttAccount))?.lastError).toBe('PERMISSION_MISSING');
  });
});

describe('[MTY-NF3] meta MET-NF2 com TikTok e YouTube', () => {
  it('[MTY-NF3][MTY-01.1] ≥ 98% dos destinos TikTok/YouTube com a coleta T+1h até T+24h, com falhas temporárias no meio', async () => {
    const targets: { id: string; publishedAt: Date }[] = [];
    for (let i = 0; i < 120; i++) {
      // Publicados entre 1h05 e ~23h atrás: todos na janela do marco T+1h.
      const age = HOUR + 5 * MINUTE + i * 11 * MINUTE;
      const row = await seedPublished(i % 2 === 0 ? 'TIKTOK' : 'YOUTUBE', age);
      targets.push({ id: row.id, publishedAt: row.publishedAt! });
    }
    // Algumas chamadas falham (limite e 5xx): esperam e voltam no ciclo seguinte do sweep.
    tt.willPost({ type: 'temporary', kind: 'RATE_LIMITED' }, { type: 'temporary' });
    yt.willPost({ type: 'temporary' });

    await sweepNow();
    await drained();
    // O tempo da espera passou (15 min, bem antes de T+24h).
    await db.postMetric.updateMany({
      where: { targetId: { in: targets.map((t) => t.id) }, nextAttemptAt: { not: null } },
      data: { nextAttemptAt: ago(MINUTE) },
    });
    await sweepNow();
    await drained();

    const rows = await db.postMetric.findMany({ where: { targetId: { in: targets.map((t) => t.id) } } });
    const byTarget = new Map(rows.map((r) => [r.targetId, r]));
    const onTime = targets.filter((t) => {
      const m = byTarget.get(t.id);
      return (
        m?.stage === 'T1H' &&
        m.collectedAt !== null &&
        m.collectedAt.getTime() - t.publishedAt.getTime() <= 24 * HOUR
      );
    });
    expect(onTime.length / targets.length).toBeGreaterThanOrEqual(0.98);
    expect(tt.postCalls.length + yt.postCalls.length).toBe(targets.length + 3);
  }, 120_000);
});
