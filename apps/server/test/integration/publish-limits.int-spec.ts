/**
 * Limites de saída (spec 02, tarefa 11, Regra 12): concorrência por fila vinda do ambiente,
 * limitador do BullMQ por fila e contador por conta no Redis, com filas, Postgres e Redis reais e o
 * publisher falso.
 */
import { randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplicationContext } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorker } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import type { PrismaClient, SocialPlatform } from '../../src/generated/prisma/client';
import { REDIS } from '../../src/infra/redis/redis.module';
import { FakePublisher } from '../../src/integrations/social/publishers/fake.publisher';
import { PublisherRegistry } from '../../src/integrations/social/publishers/publisher-registry';
import {
  PUBLISH_LIMITS,
  PUBLISH_RATE_WINDOW_MS,
  publishRateKey,
} from '../../src/modules/posts/publish-limits';
import { type PostJob, PublishQueue, publishQueueName } from '../../src/modules/posts/publish-queue';
import { FacebookPublishProcessor, TikTokPublishProcessor } from '../../src/modules/posts/publish.processor';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

let worker: INestApplicationContext;
let db: PrismaClient;
let redis: Redis;
let ids: TenantFixture;
let userId: string;
let videoAssetId: string;
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });

/** Concorrência do Facebook neste arquivo: diferente do padrão (8), para provar que vem do ambiente. */
const FACEBOOK_CONCURRENCY = 2;
const TIKTOK_QUEUE_RATE = 45;

const queue = (platform: SocialPlatform) =>
  worker.get<Queue<PostJob>>(getQueueToken(publishQueueName(platform)));
const fake = (platform: SocialPlatform) => worker.get(PublisherRegistry).get(platform) as FakePublisher;
const target = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id } });

async function seedAccount(platform: 'FACEBOOK' | 'TIKTOK') {
  const grant = await db.socialGrant.create({
    data: {
      locationId: ids.locationA1,
      authProvider: platform === 'FACEBOOK' ? 'META_FACEBOOK' : 'TIKTOK',
      externalUserId: `pessoa-${randomUUID()}`,
      status: 'ACTIVE',
      accessTokenEnc: cipher.encrypt('token-do-grant'),
      refreshTokenEnc: platform === 'TIKTOK' ? cipher.encrypt('refresh-do-grant') : null,
      accessExpiresAt: platform === 'TIKTOK' ? new Date(Date.now() + 12 * 3_600_000) : null,
      scopes: ['escopo'],
      createdByUserId: userId,
    },
  });
  const account = await db.socialAccount.create({
    data: {
      locationId: ids.locationA1,
      grantId: grant.id,
      platform,
      authProvider: platform === 'FACEBOOK' ? 'META_FACEBOOK' : 'TIKTOK',
      type: platform === 'FACEBOOK' ? 'FACEBOOK_PAGE' : 'TIKTOK_PROFILE',
      externalId: `conta-${randomUUID()}`,
      name: 'Conta da clínica',
      accessTokenEnc: platform === 'FACEBOOK' ? cipher.encrypt('token-da-pagina') : null,
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return account.id;
}

/** Destino já reservado pelo dispatcher (`QUEUED`, tentativa 1): texto no Facebook, vídeo no TikTok. */
async function seedTarget(platform: 'FACEBOOK' | 'TIKTOK', accountId: string) {
  const post = await db.post.create({
    data: { locationId: ids.locationA1, caption: 'Legenda do post', createdBy: userId },
  });
  if (platform === 'TIKTOK') {
    await db.postMedia.create({
      data: { postId: post.id, locationId: ids.locationA1, assetId: videoAssetId, position: 0 },
    });
  }
  return db.postTarget.create({
    data: {
      postId: post.id,
      locationId: ids.locationA1,
      accountId,
      platform,
      format: platform === 'FACEBOOK' ? 'TEXT' : 'VIDEO',
      options: platform === 'TIKTOK' ? { privacy: 'SELF_ONLY' } : {},
      status: 'QUEUED',
      attempt: 1,
      runAt: new Date(Date.now() - 5_000),
      queuedAt: new Date(),
    },
  });
}

async function enqueue(platform: SocialPlatform, targetIds: string[]) {
  const publishQueue = worker.get(PublishQueue);
  for (const targetId of targetIds) {
    await publishQueue.enqueuePublish(platform, {
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      targetId,
      attempt: 1,
    });
  }
}

const delayedOf = async (platform: SocialPlatform) =>
  (await queue(platform).getJobs(['delayed'])).filter((job) => job.name === 'publish');

beforeAll(async () => {
  db = superClient();
  Object.assign(
    process.env,
    testEnv({
      PUBLISH_CONCURRENCY_FACEBOOK: String(FACEBOOK_CONCURRENCY),
      PUBLISH_QUEUE_RATE_TIKTOK: String(TIKTOK_QUEUE_RATE),
    }),
  );
  worker = await createWorker();
  redis = worker.get<Redis>(REDIS);
});

beforeEach(async () => {
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  const assetId = randomUUID();
  await db.asset.create({
    data: {
      id: assetId,
      locationId: ids.locationA1,
      kind: 'VIDEO',
      fileName: 'video.mp4',
      storageKey: `locations/${ids.locationA1}/assets/${assetId}`,
      mime: 'video/mp4',
      sizeBytes: 5_000_000,
      width: 1080,
      height: 1920,
      durationMs: 15_000,
      status: 'READY',
      createdBy: userId,
    },
  });
  videoAssetId = assetId;
  fake('FACEBOOK').reset();
  fake('TIKTOK').reset();
});

afterEach(async () => {
  // Os jobs atrasados não podem disparar nos testes seguintes.
  for (const platform of ['FACEBOOK', 'TIKTOK'] as const) await queue(platform).drain(true);
});

afterAll(async () => {
  await worker.close();
  await db.$disconnect();
});

describe('[AGE-NF5] limites de saída por fila', () => {
  it('[AGE-NF5] a concorrência e o limitador de cada fila vêm do ambiente, com os padrões da Regra 12', () => {
    const facebook = worker.get(FacebookPublishProcessor).worker;
    const tiktok = worker.get(TikTokPublishProcessor).worker;
    expect(facebook.concurrency).toBe(FACEBOOK_CONCURRENCY);
    expect(tiktok.concurrency).toBe(4);
    expect(facebook.opts.limiter).toEqual({
      max: 600,
      duration: PUBLISH_RATE_WINDOW_MS,
    });
    expect(tiktok.opts.limiter).toEqual({
      max: TIKTOK_QUEUE_RATE,
      duration: PUBLISH_RATE_WINDOW_MS,
    });
    expect(facebook.isRunning()).toBe(true);
  });

  it('[AGE-NF5] a fila nunca roda mais publicações ao mesmo tempo que a concorrência', async () => {
    const publisher = fake('FACEBOOK');
    publisher.latencyMs = 300;
    const accountId = await seedAccount('FACEBOOK');
    const rows: Array<Awaited<ReturnType<typeof seedTarget>>> = [];
    for (let i = 0; i < 6; i += 1) rows.push(await seedTarget('FACEBOOK', accountId));
    await enqueue(
      'FACEBOOK',
      rows.map((row) => row.id),
    );

    await vi.waitFor(() => expect(publisher.posted).toHaveLength(6), { timeout: 20_000, interval: 100 });
    expect(publisher.maxInFlight).toBe(FACEBOOK_CONCURRENCY);
    // O falso registra o post antes de o worker gravar `PUBLISHED`: espera a gravação também.
    await vi.waitFor(
      async () => {
        for (const row of rows) expect((await target(row.id)).status).toBe('PUBLISHED');
      },
      { timeout: 5_000, interval: 100 },
    );
  });
});

describe('[AGE-NF5] limite por conta', () => {
  it('[AGE-NF5] 10 destinos da mesma conta TikTok no mesmo minuto: 6 saem, 4 esperam sem gastar tentativa', async () => {
    const publisher = fake('TIKTOK');
    const accountId = await seedAccount('TIKTOK');
    const rows = [];
    for (let i = 0; i < 10; i += 1) rows.push(await seedTarget('TIKTOK', accountId));
    await enqueue(
      'TIKTOK',
      rows.map((row) => row.id),
    );

    await vi.waitFor(
      async () => {
        expect(publisher.posted).toHaveLength(6);
        expect(await delayedOf('TIKTOK')).toHaveLength(4);
      },
      { timeout: 20_000, interval: 100 },
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(publisher.posted).toHaveLength(6);

    const states = await Promise.all(rows.map((row) => target(row.id)));
    expect(states.filter((row) => row.status === 'PUBLISHED')).toHaveLength(6);
    const waiting = states.filter((row) => row.status !== 'PUBLISHED');
    expect(waiting).toHaveLength(4);
    for (const row of waiting) {
      expect(row).toMatchObject({ status: 'QUEUED', attempt: 1, autoRetries: 0, startedAt: null });
    }

    const delayed = await delayedOf('TIKTOK');
    expect(delayed.map((job) => job.data.targetId).sort()).toEqual(waiting.map((row) => row.id).sort());
    for (const job of delayed) {
      expect(job.attemptsMade).toBe(0);
      expect(job.data).toMatchObject({ attempt: 1 });
      // Voltam quando a janela da conta vira: no máximo 60 s depois.
      expect(job.timestamp + job.delay).toBeLessThanOrEqual(Date.now() + PUBLISH_RATE_WINDOW_MS);
    }
    expect(Number(await redis.get(publishRateKey(accountId)))).toBe(PUBLISH_LIMITS.TIKTOK.perAccount);
  });

  it('[AGE-NF5] contas diferentes não se bloqueiam', async () => {
    const publisher = fake('TIKTOK');
    const full = await seedAccount('TIKTOK');
    const other = await seedAccount('TIKTOK');
    // A primeira conta já gastou o minuto.
    await redis.set(publishRateKey(full), PUBLISH_LIMITS.TIKTOK.perAccount, 'PX', PUBLISH_RATE_WINDOW_MS);
    const blocked = await seedTarget('TIKTOK', full);
    const free = await seedTarget('TIKTOK', other);
    await enqueue('TIKTOK', [blocked.id, free.id]);

    await vi.waitFor(
      async () => {
        expect((await target(free.id)).status).toBe('PUBLISHED');
        expect(await delayedOf('TIKTOK')).toHaveLength(1);
      },
      { timeout: 20_000, interval: 100 },
    );
    expect(publisher.posted.map((post) => post.targetId)).toEqual([free.id]);
    expect((await target(blocked.id)).status).toBe('QUEUED');
  });

  it('[AGE-NF5] job antigo (outra tentativa) não gasta o limite da conta', async () => {
    const accountId = await seedAccount('TIKTOK');
    const row = await seedTarget('TIKTOK', accountId);
    await db.postTarget.update({ where: { id: row.id }, data: { attempt: 2 } });
    await enqueue('TIKTOK', [row.id]);

    await vi.waitFor(
      async () => expect(await queue('TIKTOK').getJobs(['waiting', 'active', 'delayed'])).toHaveLength(0),
      { timeout: 10_000, interval: 100 },
    );
    expect(await redis.get(publishRateKey(accountId))).toBeNull();
    expect(fake('TIKTOK').calls.publish).toBe(0);
  });
});
