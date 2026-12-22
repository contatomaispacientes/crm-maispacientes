/**
 * Varredura das coletas de métricas no scheduler (spec 04, tarefa 5), com Postgres e Redis reais.
 * O banco é compartilhado entre os arquivos: as conferências filtram pelos ids criados aqui.
 */
import { randomUUID } from 'node:crypto';
import type { MetricLadderStage, SocialPlatform } from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplicationContext } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import Redis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createScheduler } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import type { PrismaClient } from '../../src/generated/prisma/client';
import {
  COLLECT_ACCOUNT_JOB,
  COLLECT_POST_JOB,
  METRICS_QUEUE,
  type MetricsJob,
} from '../../src/modules/metrics/metrics-queue';
import { MetricsSweepService } from '../../src/modules/scheduling/metrics-sweep';
import { LOCK_KEY } from '../../src/modules/scheduling/scheduler-keys';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PROVIDER = {
  FACEBOOK: 'META_FACEBOOK',
  INSTAGRAM: 'META_INSTAGRAM',
  TIKTOK: 'TIKTOK',
  YOUTUBE: 'GOOGLE',
} as const;
const TYPE = {
  FACEBOOK: 'FACEBOOK_PAGE',
  INSTAGRAM: 'INSTAGRAM_BUSINESS',
  TIKTOK: 'TIKTOK_PROFILE',
  YOUTUBE: 'YOUTUBE_CHANNEL',
} as const;

const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });
let db: PrismaClient;
let redis: Redis;
let scheduler: INestApplicationContext;
let queue: Queue<MetricsJob>;
let ids: TenantFixture;
let userId: string;

/** 10 min depois da hora cheia: dois ciclos de 5 min ficam na mesma hora UTC. */
const cycleNow = () => new Date(Math.floor(Date.now() / HOUR) * HOUR + 10 * MINUTE);
const sweep = (now: Date) => scheduler.get(MetricsSweepService).runIfDue(now);

async function seedAccount(
  platform: SocialPlatform,
  opts: { locationId?: string; status?: 'ACTIVE' | 'NEEDS_REAUTH' } = {},
) {
  const locationId = opts.locationId ?? ids.locationA1;
  const grant = await db.socialGrant.create({
    data: {
      locationId,
      authProvider: PROVIDER[platform],
      externalUserId: `pessoa-${randomUUID()}`,
      status: 'ACTIVE',
      accessTokenEnc: cipher.encrypt('token-do-grant'),
      scopes: ['escopo'],
      createdByUserId: (await db.locationUser.findFirst({ where: { locationId } }))?.userId ?? userId,
    },
  });
  return db.socialAccount.create({
    data: {
      locationId,
      grantId: grant.id,
      platform,
      authProvider: PROVIDER[platform],
      type: TYPE[platform],
      externalId: `ext-${randomUUID()}`,
      name: 'Conta',
      status: opts.status ?? 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
}

async function seedPublished(
  account: { id: string; locationId: string; platform: SocialPlatform },
  publishedAt: Date,
  metrics?: {
    stage?: MetricLadderStage | null;
    nextAttemptAt?: Date | null;
    done?: boolean;
    failures?: number;
  },
) {
  const post = await db.post.create({
    data: {
      locationId: account.locationId,
      caption: 'Legenda',
      createdBy:
        (await db.locationUser.findFirst({ where: { locationId: account.locationId } }))?.userId ?? userId,
    },
  });
  const target = await db.postTarget.create({
    data: {
      postId: post.id,
      locationId: account.locationId,
      accountId: account.id,
      platform: account.platform,
      format: 'PHOTO',
      status: 'PUBLISHED',
      runAt: publishedAt,
      publishedAt,
      externalId: `post-${randomUUID()}`,
    },
  });
  if (metrics) {
    await db.postMetric.create({
      data: {
        targetId: target.id,
        locationId: account.locationId,
        stage: metrics.stage ?? null,
        nextAttemptAt: metrics.nextAttemptAt ?? null,
        done: metrics.done ?? false,
        failures: metrics.failures ?? 0,
      },
    });
  }
  return target;
}

const jobsOf = async (name: string): Promise<Job<MetricsJob>[]> =>
  (await queue.getJobs(['waiting', 'delayed', 'completed', 'failed', 'active'])).filter(
    (j) => j.name === name,
  );
/** Marco enfileirado por destino, só dos destinos dados. */
async function stagesFor(targetIds: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const job of await jobsOf(COLLECT_POST_JOB)) {
    const data = job.data as { targetId: string; stage: string };
    if (targetIds.includes(data.targetId)) {
      expect(out[data.targetId], 'destino enfileirado duas vezes').toBeUndefined();
      out[data.targetId] = data.stage;
    }
  }
  return out;
}

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  Object.assign(process.env, testEnv());
  // Outra "instância" fica com a trava: o laço deste scheduler não varre por conta própria.
  await redis.set(LOCK_KEY, 'outra-instancia', 'PX', 10 * 60_000);
  scheduler = await createScheduler();
  queue = scheduler.get<Queue<MetricsJob>>(getQueueToken(METRICS_QUEUE));
});

beforeEach(async () => {
  await queue.obliterate({ force: true });
  const keys = await redis.keys('scheduler:metrics-sweep:*');
  if (keys.length > 0) await redis.del(...keys);
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
});

afterAll(async () => {
  await queue.obliterate({ force: true });
  await scheduler.close();
  await redis.del(LOCK_KEY);
  redis.disconnect();
  await db.$disconnect();
});

describe('metrics-sweep: destinos publicados', () => {
  it('[MET-01.1] marco certo em 1h, 24h e 7d; 59 min ainda não; marco já coletado não repete', async () => {
    const now = cycleNow();
    const ig = await seedAccount('INSTAGRAM');
    const fb = await seedAccount('FACEBOOK');
    const at = (ms: number) => new Date(now.getTime() - ms);
    const t59 = await seedPublished(ig, at(59 * MINUTE));
    const t1h = await seedPublished(ig, at(HOUR));
    const t24h = await seedPublished(fb, at(DAY), { stage: 'T1H' });
    const t7d = await seedPublished(fb, at(7 * DAY), { stage: 'T24H' });
    const between = await seedPublished(ig, at(5 * HOUR), { stage: 'T1H' });
    const frozen = await seedPublished(fb, at(7 * DAY + HOUR), { stage: 'T7D', done: true });
    const gone = await seedPublished(ig, at(2 * DAY), { stage: 'T1H', done: true });

    await sweep(now);

    expect(await stagesFor([t59.id, t1h.id, t24h.id, t7d.id, between.id, frozen.id, gone.id])).toEqual({
      [t1h.id]: 'T1H',
      [t24h.id]: 'T24H',
      [t7d.id]: 'T7D',
    });
  });

  it('[MET-01.3] marcos vencidos sem coleta viram uma só coleta do mais recente; mais de 8 dias é ignorado', async () => {
    const now = cycleNow();
    const ig = await seedAccount('INSTAGRAM');
    const at = (ms: number) => new Date(now.getTime() - ms);
    const late24 = await seedPublished(ig, at(3 * DAY));
    const late7d = await seedPublished(ig, at(7 * DAY + 5 * HOUR), { stage: 'T1H' });
    const old = await seedPublished(ig, at(8 * DAY + MINUTE));
    const oldWithRow = await seedPublished(ig, at(9 * DAY), { stage: 'T24H' });

    await sweep(now);

    expect(await stagesFor([late24.id, late7d.id, old.id, oldWithRow.id])).toEqual({
      [late24.id]: 'T24H',
      [late7d.id]: 'T7D',
    });
  });

  it('[MET-01.4] espera da nova tentativa: só depois de next_attempt_at, com jobId novo por tentativa', async () => {
    const now = cycleNow();
    const fb = await seedAccount('FACEBOOK');
    const at = (ms: number) => new Date(now.getTime() - ms);
    const waiting = await seedPublished(fb, at(2 * HOUR), {
      nextAttemptAt: new Date(now.getTime() + MINUTE),
      failures: 1,
    });
    const retryAt = new Date(now.getTime() - MINUTE);
    const retry = await seedPublished(fb, at(2 * HOUR), { nextAttemptAt: retryAt, failures: 1 });

    await sweep(now);

    expect(await stagesFor([waiting.id, retry.id])).toEqual({ [retry.id]: 'T1H' });
    const [job] = (await jobsOf(COLLECT_POST_JOB)).filter(
      (j) => (j.data as { targetId: string }).targetId === retry.id,
    );
    expect(job!.id).toBe(`post-metrics-${retry.id}-T1H-${retryAt.getTime()}`);
  });

  it('[MET-01.1][MTY-03.1] TikTok e YouTube entram; destinos não publicados ficam de fora', async () => {
    const now = cycleNow();
    const at = new Date(now.getTime() - 2 * HOUR);
    const tiktok = await seedPublished(await seedAccount('TIKTOK'), at);
    const youtube = await seedPublished(await seedAccount('YOUTUBE'), at);
    const ig = await seedAccount('INSTAGRAM');
    const failed = await seedPublished(ig, at);
    await db.postTarget.update({ where: { id: failed.id }, data: { status: 'FAILED' } });

    await sweep(now);

    expect(await stagesFor([tiktok.id, youtube.id, failed.id])).toEqual({
      [tiktok.id]: 'T1H',
      [youtube.id]: 'T1H',
    });
  });

  it('[MET-01.5] conta fora de ACTIVE não é coletada', async () => {
    const now = cycleNow();
    const reauth = await seedAccount('INSTAGRAM', { status: 'NEEDS_REAUTH' });
    const target = await seedPublished(reauth, new Date(now.getTime() - 2 * HOUR));

    await sweep(now);

    expect(await stagesFor([target.id])).toEqual({});
    const accounts = (await jobsOf(COLLECT_ACCOUNT_JOB)).filter(
      (j) => (j.data as { accountId: string }).accountId === reauth.id,
    );
    expect(accounts).toHaveLength(0);
  });

  it('[MET-01.1][MET-NF3] payload com o tenant de cada sub-conta e só ids; jobId sem ":"', async () => {
    const now = cycleNow();
    const a = await seedPublished(await seedAccount('INSTAGRAM'), new Date(now.getTime() - HOUR));
    const b = await seedPublished(
      await seedAccount('FACEBOOK', { locationId: ids.locationB1 }),
      new Date(now.getTime() - HOUR),
    );

    await sweep(now);

    const jobs = (await jobsOf(COLLECT_POST_JOB)).filter((j) =>
      [a.id, b.id].includes((j.data as { targetId: string }).targetId),
    );
    expect(jobs.map((j) => j.data).sort((x, y) => x.locationId!.localeCompare(y.locationId!))).toEqual(
      [
        { agencyId: ids.agencyA, locationId: ids.locationA1, targetId: a.id, stage: 'T1H' },
        { agencyId: ids.agencyB, locationId: ids.locationB1, targetId: b.id, stage: 'T1H' },
      ].sort((x, y) => x.locationId.localeCompare(y.locationId)),
    );
    for (const job of jobs) {
      expect(job.id).not.toContain(':');
      expect(job.opts.attempts).toBe(1);
    }
  });
});

describe('metrics-sweep: contas', () => {
  it('[MET-02.1][MTY-03.1] contas ACTIVE das quatro redes sem sincronização ou com next_run_at vencido, com o tenant', async () => {
    const now = cycleNow();
    const noSync = await seedAccount('INSTAGRAM');
    const due = await seedAccount('FACEBOOK', { locationId: ids.locationB1 });
    await db.metricSync.create({
      data: { accountId: due.id, locationId: due.locationId, nextRunAt: new Date(now.getTime() - MINUTE) },
    });
    const later = await seedAccount('FACEBOOK');
    await db.metricSync.create({
      data: { accountId: later.id, locationId: later.locationId, nextRunAt: new Date(now.getTime() + HOUR) },
    });
    const tiktok = await seedAccount('TIKTOK');
    const youtube = await seedAccount('YOUTUBE');
    const mine = [noSync.id, due.id, later.id, tiktok.id, youtube.id];

    await sweep(now);

    const jobs = (await jobsOf(COLLECT_ACCOUNT_JOB)).filter((j) =>
      mine.includes((j.data as { accountId: string }).accountId),
    );
    expect(
      jobs
        .map((j) => j.data as { locationId: string; accountId: string })
        .sort((x, y) => x.locationId.localeCompare(y.locationId) || x.accountId.localeCompare(y.accountId)),
    ).toEqual(
      [
        { agencyId: ids.agencyA, locationId: ids.locationA1, accountId: noSync.id },
        { agencyId: ids.agencyB, locationId: ids.locationB1, accountId: due.id },
        { agencyId: ids.agencyA, locationId: ids.locationA1, accountId: tiktok.id },
        { agencyId: ids.agencyA, locationId: ids.locationA1, accountId: youtube.id },
      ].sort((x, y) => x.locationId.localeCompare(y.locationId) || x.accountId.localeCompare(y.accountId)),
    );
    const hour = now.toISOString().slice(0, 13).replace(/[-T]/g, '');
    expect(jobs.map((j) => j.id).sort()).toEqual(
      [noSync.id, due.id, tiktok.id, youtube.id].map((id) => `account-metrics-${id}-${hour}`).sort(),
    );
  });
});

describe('metrics-sweep: ciclos seguidos', () => {
  it('[MET-01.1][MET-02.1] varre uma vez por ciclo de 5 min e não duplica jobs em ciclos seguidos', async () => {
    const now = cycleNow();
    const ig = await seedAccount('INSTAGRAM');
    const target = await seedPublished(ig, new Date(now.getTime() - 2 * HOUR));
    const mine = (j: Job<MetricsJob>) =>
      (j.data as { targetId?: string }).targetId === target.id ||
      (j.data as { accountId?: string }).accountId === ig.id;
    const count = async () =>
      (await jobsOf(COLLECT_POST_JOB)).filter(mine).length +
      (await jobsOf(COLLECT_ACCOUNT_JOB)).filter(mine).length;

    await sweep(now);
    expect(await count()).toBe(2);

    // Mesmo ciclo: a marca no Redis segura a varredura.
    const sweeper = scheduler.get(MetricsSweepService);
    await sweeper.runIfDue(new Date(now.getTime() + MINUTE));
    // Ciclo seguinte: varre de novo, mas o jobId deduplica.
    await sweep(new Date(now.getTime() + 5 * MINUTE));
    await sweep(new Date(now.getTime() + 10 * MINUTE));

    expect(await count()).toBe(2);
    expect(await redis.keys('scheduler:metrics-sweep:*')).toHaveLength(3);
  });
});
