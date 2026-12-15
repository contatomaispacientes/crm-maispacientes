/**
 * Extensão das séries no scheduler (spec 06, tarefa 4), com Postgres e Redis reais. O banco é
 * compartilhado entre os arquivos: as conferências filtram pelos ids criados aqui.
 */
import { addDays, SERIES_HORIZON_DAYS } from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplicationContext } from '@nestjs/common';
import type { Queue } from 'bullmq';
import Redis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createScheduler } from '../../src/app/bootstrap';
import type { PrismaClient } from '../../src/generated/prisma/client';
import {
  MATERIALIZE_SERIES_JOB,
  type MaterializeSeriesJob,
  SERIES_QUEUE,
} from '../../src/modules/posts/series-queue';
import { dateValue } from '../../src/modules/posts/series-store';
import { LOCK_KEY } from '../../src/modules/scheduling/scheduler-keys';
import { SeriesSweepService } from '../../src/modules/scheduling/series-sweep';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { testEnv } from '../test-api';

const HOUR = 60 * 60_000;

let db: PrismaClient;
let redis: Redis;
let scheduler: INestApplicationContext;
let queue: Queue<MaterializeSeriesJob>;
let ids: TenantFixture;
let userId: string;

const sweep = (now: Date) => scheduler.get(SeriesSweepService).runIfDue(now);
const today = () => new Date().toISOString().slice(0, 10);

async function seedSeries(
  locationId: string,
  opts: { materializedUntil: string; untilOn?: string; ended?: boolean },
) {
  const createdBy = (await db.locationUser.findFirstOrThrow({ where: { locationId } })).userId;
  const template = await db.post.create({
    data: { locationId, caption: 'Modelo', createdBy, isSeriesTemplate: true },
  });
  return db.postSeries.create({
    data: {
      locationId,
      templatePostId: template.id,
      weekdays: [1, 3],
      minuteOfDay: 540,
      startsOn: dateValue(addDays(today(), -30)),
      untilOn: opts.untilOn ? dateValue(opts.untilOn) : null,
      materializedUntil: dateValue(opts.materializedUntil),
      endedAt: opts.ended ? new Date() : null,
      createdBy,
    },
  });
}

const jobsFor = async (seriesIds: string[]) =>
  (await queue.getJobs(['waiting', 'delayed', 'completed', 'failed', 'active'])).filter((j) =>
    seriesIds.includes(j.data.seriesId),
  );

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  Object.assign(process.env, testEnv());
  // Outra "instância" fica com a trava: o laço deste scheduler não varre por conta própria.
  await redis.set(LOCK_KEY, 'outra-instancia', 'PX', 10 * 60_000);
  scheduler = await createScheduler();
  queue = scheduler.get<Queue<MaterializeSeriesJob>>(getQueueToken(SERIES_QUEUE));
});

beforeEach(async () => {
  await queue.obliterate({ force: true });
  const keys = await redis.keys('scheduler:series-sweep:*');
  if (keys.length > 0) await redis.del(...keys);
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  await db.locationUser.create({
    data: { locationId: ids.locationA2, userId, agencyId: ids.agencyA, role: 'MANAGER' },
  });
});

afterAll(async () => {
  await queue.obliterate({ force: true });
  await scheduler.close();
  await redis.del(LOCK_KEY);
  redis.disconnect();
  await db.$disconnect();
});

describe('series-sweep', () => {
  it('[LOP-02.2] enfileira com o tenant só as séries atrás do horizonte, abertas e antes da data final', async () => {
    const horizon = addDays(today(), SERIES_HORIZON_DAYS);
    const behind = await seedSeries(ids.locationA1, { materializedUntil: addDays(today(), 10) });
    const otherLocation = await seedSeries(ids.locationB1, { materializedUntil: today() });
    const withUntil = await seedSeries(ids.locationA2, {
      materializedUntil: addDays(today(), 5),
      untilOn: addDays(today(), 20),
    });
    const atHorizon = await seedSeries(ids.locationA1, { materializedUntil: horizon });
    const ended = await seedSeries(ids.locationA1, { materializedUntil: today(), ended: true });
    const untilReached = await seedSeries(ids.locationA1, {
      materializedUntil: addDays(today(), 7),
      untilOn: addDays(today(), 7),
    });
    const all = [behind, otherLocation, withUntil, atHorizon, ended, untilReached].map((s) => s.id);

    await sweep(new Date());

    const jobs = await jobsFor(all);
    expect(jobs.map((j) => j.name)).toEqual(jobs.map(() => MATERIALIZE_SERIES_JOB));
    const byId = Object.fromEntries(jobs.map((j) => [j.data.seriesId, j]));
    expect(Object.keys(byId).sort()).toEqual([behind.id, otherLocation.id, withUntil.id].sort());
    expect(byId[behind.id]!.data).toEqual({
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      seriesId: behind.id,
    });
    expect(byId[behind.id]!.id).toBe(`series-${behind.id}-${addDays(today(), 10)}`);
    expect(byId[otherLocation.id]!.data).toMatchObject({ agencyId: ids.agencyB, locationId: ids.locationB1 });
  });

  it('[LOP-02.2][LOP-NF3] uma vez por hora (marca no Redis) e sem job repetido para o mesmo horizonte', async () => {
    const series = await seedSeries(ids.locationA1, { materializedUntil: today() });
    const now = new Date(Math.floor(Date.now() / HOUR) * HOUR + 5 * 60_000);
    await sweep(now);
    expect(await redis.exists(`scheduler:series-sweep:${Math.floor(now.getTime() / HOUR)}`)).toBe(1);
    // Na mesma hora não varre de novo; na hora seguinte varre, mas o jobId é o mesmo.
    await sweep(new Date(now.getTime() + 10 * 60_000));
    await sweep(new Date(now.getTime() + HOUR));
    expect((await jobsFor([series.id])).length).toBe(1);
  });
});
