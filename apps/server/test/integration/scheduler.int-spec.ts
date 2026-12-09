/** Scheduler: trava de instância única, heartbeat, health e limpeza de uploads pendentes. */
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createScheduler, createWorker } from '../../src/app/bootstrap';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { StorageAdapter } from '../../src/integrations/storage/storage.adapter';
import { MEDIA_QUEUE } from '../../src/modules/media/media-queue';
import { AssetCleanupService } from '../../src/modules/scheduling/asset-cleanup.service';
import { ConnectionsSweepsService } from '../../src/modules/scheduling/connections-sweeps';
import { HEARTBEAT_KEY, LOCK_KEY } from '../../src/modules/scheduling/scheduler-keys';
import { SchedulerService } from '../../src/modules/scheduling/scheduler.service';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, testEnv } from '../test-api';

/** 12:00 em São Paulo: já passou das 04:00. */
const noon = () => {
  const today = new Date().toISOString().slice(0, 10);
  return new Date(`${today}T15:00:00Z`);
};

let redis: Redis;
let db: PrismaClient;

const clearSchedulerKeys = async () => {
  const keys = await redis.keys('scheduler:*');
  if (keys.length > 0) await redis.del(...keys);
};

async function bootScheduler(): Promise<INestApplicationContext> {
  Object.assign(process.env, testEnv());
  const app = await createScheduler();
  // A limpeza disparada pelo primeiro ciclo corre em segundo plano.
  await app.get(AssetCleanupService).idle();
  await app.get(ConnectionsSweepsService).idle();
  return app;
}

beforeAll(() => {
  redis = new Redis(inject('redisUrl'));
  db = superClient();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await clearSchedulerKeys();
});

afterAll(async () => {
  redis.disconnect();
  await db.$disconnect();
});

describe('[FND-12.3] instância única e heartbeat', () => {
  it('[FND-12.3] só uma de duas instâncias tem a trava e faz heartbeat', async () => {
    const first = await bootScheduler();
    const second = await bootScheduler();
    try {
      expect(first.get(SchedulerService).isLeader).toBe(true);
      expect(second.get(SchedulerService).isLeader).toBe(false);

      await redis.del(HEARTBEAT_KEY);
      await second.get(SchedulerService).tick();
      expect(await redis.get(HEARTBEAT_KEY)).toBeNull();

      await first.get(SchedulerService).tick();
      expect(await redis.get(HEARTBEAT_KEY)).not.toBeNull();
      const ttl = await redis.pttl(LOCK_KEY);
      expect(ttl).toBeGreaterThan(55_000);
      expect(ttl).toBeLessThanOrEqual(60_000);
    } finally {
      await first.close();
      await second.close();
    }
  });

  it('[FND-12.3] a segunda assume quando a primeira para', async () => {
    const first = await bootScheduler();
    const second = await bootScheduler();
    try {
      await first.close();
      expect(await redis.get(LOCK_KEY)).toBeNull();
      await second.get(SchedulerService).tick();
      expect(second.get(SchedulerService).isLeader).toBe(true);
      expect(await redis.get(HEARTBEAT_KEY)).not.toBeNull();
    } finally {
      await second.close();
    }
  });

  it('[FND-12.3] trava expirada passa à outra, e a antiga volta para a espera sem soltá-la', async () => {
    const first = await bootScheduler();
    const second = await bootScheduler();
    try {
      await redis.del(LOCK_KEY); // a primeira travou por mais de 60 s
      await second.get(SchedulerService).tick();
      await first.get(SchedulerService).tick();
      expect(second.get(SchedulerService).isLeader).toBe(true);
      expect(first.get(SchedulerService).isLeader).toBe(false);
      const owner = await redis.get(LOCK_KEY);
      await first.close();
      expect(await redis.get(LOCK_KEY)).toBe(owner);
    } finally {
      await second.close();
    }
  });
});

describe('[FND-12.2] GET /health/scheduler', () => {
  let api: INestApplication;
  const get = () => request(api.getHttpServer()).get('/api/v1/health/scheduler');
  const beat = (ageMs: number) => redis.set(HEARTBEAT_KEY, new Date(Date.now() - ageMs).toISOString());

  beforeAll(async () => {
    api = await createTestApi();
  });
  afterAll(async () => {
    await api.close();
  });

  it('[FND-12.2] 503 sem nenhum heartbeat', async () => {
    const res = await get();
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'degraded', lastHeartbeatAt: null });
  });

  it('[FND-12.2] 503 com heartbeat de mais de 120 s ou ilegível', async () => {
    await beat(121_000);
    expect((await get()).status).toBe(503);
    await redis.set(HEARTBEAT_KEY, 'lixo');
    expect((await get()).status).toBe(503);
  });

  it('[FND-12.2] 200 com heartbeat recente', async () => {
    await beat(60_000);
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', lastHeartbeatAt: expect.any(String) });
  });
});

describe('[FND-09.5] limpeza diária de uploads não confirmados', () => {
  let scheduler: INestApplicationContext;
  let queue: Queue;
  let ids: TenantFixture;

  const hoursBefore = (now: Date, hours: number) => new Date(now.getTime() - hours * 3_600_000);
  const age = (id: string, createdAt: Date, status: 'PENDING' | 'READY' = 'PENDING') =>
    db.asset.update({ where: { id }, data: { createdAt, status } });
  const queuedFor = async (assetIds: string[]) =>
    (await queue.getJobs(['waiting', 'delayed']))
      .map((job) => job.data as { assetId: string })
      .filter((data) => assetIds.includes(data.assetId));

  beforeAll(async () => {
    scheduler = await bootScheduler();
    queue = scheduler.get<Queue>(getQueueToken(MEDIA_QUEUE));
  });
  beforeEach(async () => {
    await queue.obliterate({ force: true });
    ids = await seedTenants(db);
  });
  afterAll(async () => {
    await queue.obliterate({ force: true });
    await scheduler.close();
  });

  const run = (now: Date) => scheduler.get(AssetCleanupService).runIfDue(now);

  it('[FND-09.5] enfileira só os PENDING com mais de 24 h, cada um com o seu tenant', async () => {
    const now = noon();
    await age(ids.assetA1, hoursBefore(now, 25));
    await age(ids.assetA2, hoursBefore(now, 23));
    await age(ids.assetB1, hoursBefore(now, 48), 'READY');

    await run(now);

    expect(await queuedFor([ids.assetA1, ids.assetA2, ids.assetB1])).toEqual([
      { assetId: ids.assetA1, agencyId: ids.agencyA, locationId: ids.locationA1 },
    ]);
  });

  it('[FND-09.5] roda uma vez por dia, e de novo no dia seguinte', async () => {
    const now = noon();
    await age(ids.assetA1, hoursBefore(now, 25));
    await run(now);
    await run(now);
    expect(await queuedFor([ids.assetA1])).toHaveLength(1);
    await run(new Date(now.getTime() + 86_400_000));
    expect(await queuedFor([ids.assetA1])).toHaveLength(2);
  });

  it('[FND-09.5] antes das 04:00 locais não roda', async () => {
    const now = new Date(noon().getTime() - 9 * 3_600_000); // 03:00 em São Paulo
    await age(ids.assetA1, hoursBefore(now, 25));
    await run(now);
    expect(await queuedFor([ids.assetA1])).toHaveLength(0);
  });

  it('[FND-09.5] falha ao enfileirar não marca o dia como feito: o ciclo seguinte tenta de novo', async () => {
    const now = noon();
    await age(ids.assetA1, hoursBefore(now, 25));
    const add = vi.spyOn(queue, 'add').mockRejectedValueOnce(new Error('redis fora'));
    await run(now);
    add.mockRestore();
    await run(now);
    expect(await queuedFor([ids.assetA1])).toHaveLength(1);
  });

  it('[FND-09.5] [FND-06.5] o worker remove só os pendentes antigos, dentro do tenant de cada um', async () => {
    const now = noon();
    await age(ids.assetA1, hoursBefore(now, 25));
    await age(ids.assetA2, hoursBefore(now, 1));
    await age(ids.assetB1, hoursBefore(now, 30));
    await run(now);

    Object.assign(process.env, testEnv());
    const worker = await createWorker();
    const remove = vi.spyOn(worker.get(StorageAdapter), 'delete').mockResolvedValue();
    try {
      await vi.waitFor(
        async () => {
          expect(await db.asset.count({ where: { id: { in: [ids.assetA1, ids.assetB1] } } })).toBe(0);
          expect(remove).toHaveBeenCalledWith(`locations/${ids.locationA1}/assets/${ids.assetA1}`);
          expect(remove).toHaveBeenCalledWith(`locations/${ids.locationB1}/assets/${ids.assetB1}`);
        },
        { timeout: 15_000, interval: 200 },
      );
      expect(await db.asset.count({ where: { id: ids.assetA2 } })).toBe(1);
    } finally {
      await worker.close();
    }
  });
});
