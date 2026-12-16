/**
 * Varredura das filas no scheduler (spec 11, tarefa 3), com Postgres e Redis reais. O banco é
 * compartilhado entre os arquivos: as conferências filtram pelos ids criados aqui.
 */
import { randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplicationContext } from '@nestjs/common';
import type { Queue } from 'bullmq';
import Redis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createScheduler } from '../../src/app/bootstrap';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { FILL_QUEUE_JOB, type FillQueueJob, QUEUES_QUEUE } from '../../src/modules/queues/queue-jobs';
import { QueuesSweepService } from '../../src/modules/scheduling/queues-sweep';
import { LOCK_KEY } from '../../src/modules/scheduling/scheduler-keys';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { testEnv } from '../test-api';

const HOUR = 60 * 60_000;

let db: PrismaClient;
let redis: Redis;
let scheduler: INestApplicationContext;
let queue: Queue<FillQueueJob>;
let ids: TenantFixture;

const sweep = (now: Date) => scheduler.get(QueuesSweepService).runIfDue(now);

async function seedQueue(locationId: string, paused = false) {
  const createdBy = (await db.locationUser.findFirstOrThrow({ where: { locationId } })).userId;
  return db.contentQueue.create({
    data: { locationId, name: randomUUID(), slots: [540], createdBy, pausedAt: paused ? new Date() : null },
  });
}

const jobsFor = async (queueIds: string[]) =>
  (await queue.getJobs(['waiting', 'delayed', 'completed', 'failed', 'active'])).filter((j) =>
    queueIds.includes(j.data.queueId),
  );

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  Object.assign(process.env, testEnv());
  // Outra "instância" fica com a trava: o laço deste scheduler não varre por conta própria.
  await redis.set(LOCK_KEY, 'outra-instancia', 'PX', 10 * 60_000);
  scheduler = await createScheduler();
  queue = scheduler.get<Queue<FillQueueJob>>(getQueueToken(QUEUES_QUEUE));
});

beforeEach(async () => {
  await queue.obliterate({ force: true });
  const keys = await redis.keys('scheduler:queues-sweep:*');
  if (keys.length > 0) await redis.del(...keys);
  ids = await seedTenants(db);
});

afterAll(async () => {
  await queue.obliterate({ force: true });
  await scheduler.close();
  await redis.del(LOCK_KEY);
  redis.disconnect();
  await db.$disconnect();
});

describe('queues-sweep', () => {
  it('[FIL-03.1] enfileira com o tenant só as filas ativas, de qualquer sub-conta', async () => {
    const active = await seedQueue(ids.locationA1);
    const other = await seedQueue(ids.locationB1);
    const paused = await seedQueue(ids.locationA1, true);
    const now = new Date();
    await sweep(now);

    const jobs = await jobsFor([active.id, other.id, paused.id]);
    expect(jobs.map((j) => j.name)).toEqual(jobs.map(() => FILL_QUEUE_JOB));
    const byId = Object.fromEntries(jobs.map((j) => [j.data.queueId, j]));
    expect(Object.keys(byId).sort()).toEqual([active.id, other.id].sort());
    expect(byId[active.id]!.data).toEqual({
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      queueId: active.id,
    });
    expect(byId[active.id]!.id).toBe(`queue-${active.id}-${now.toISOString().slice(0, 10)}`);
    expect(byId[other.id]!.data).toMatchObject({ agencyId: ids.agencyB, locationId: ids.locationB1 });
  });

  it('[FIL-03.1][FIL-NF2] uma vez por hora (marca no Redis) e um job por fila e dia', async () => {
    const target = await seedQueue(ids.locationA1);
    const now = new Date(Math.floor(Date.now() / HOUR) * HOUR + 5 * 60_000);
    await sweep(now);
    expect(await redis.exists(`scheduler:queues-sweep:${Math.floor(now.getTime() / HOUR)}`)).toBe(1);
    await sweep(new Date(now.getTime() + 10 * 60_000));
    await sweep(new Date(now.getTime() + HOUR));
    const jobs = await jobsFor([target.id]);
    const days = new Set([now, new Date(now.getTime() + HOUR)].map((d) => d.toISOString().slice(0, 10)));
    expect(jobs.length).toBe(days.size);
  });

  it('[FIL-03.1] ignora as filas de sub-contas arquivadas', async () => {
    const active = await seedQueue(ids.locationA1);
    const archived = await seedQueue(ids.locationB1);
    await db.location.update({ where: { id: ids.locationB1 }, data: { status: 'ARCHIVED' } });
    await sweep(new Date());
    const jobs = await jobsFor([active.id, archived.id]);
    expect(jobs.map((j) => j.data.queueId)).toEqual([active.id]);
  });
});
