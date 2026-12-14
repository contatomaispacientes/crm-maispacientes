/** Heartbeat do worker (processo sem porta): chave no Redis, arquivo do healthcheck e GET /health/worker. */
import { rm, stat } from 'node:fs/promises';
import type { INestApplication } from '@nestjs/common';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createScheduler, createWorker } from '../../src/app/bootstrap';
import { livenessFile } from '../../src/common/observability/liveness';
import { WORKER_HEARTBEAT_KEY } from '../../src/modules/health/heartbeat-keys';
import { createTestApi, testEnv } from '../test-api';

let redis: Redis;

beforeAll(() => {
  redis = new Redis(inject('redisUrl'));
});

beforeEach(async () => {
  await redis.del(WORKER_HEARTBEAT_KEY);
});

afterAll(() => {
  redis.disconnect();
});

describe('heartbeat do worker e do scheduler', () => {
  it('o worker grava o heartbeat no Redis e o arquivo de vida ao subir', async () => {
    await rm(livenessFile('worker'), { force: true });
    const before = Date.now();
    Object.assign(process.env, testEnv());
    const worker = await createWorker();
    try {
      const beat = Date.parse((await redis.get(WORKER_HEARTBEAT_KEY)) ?? '');
      expect(beat).toBeGreaterThanOrEqual(before - 1_000);
      expect((await stat(livenessFile('worker'))).mtimeMs).toBeGreaterThanOrEqual(before - 1_000);
    } finally {
      await worker.close();
    }
  });

  it('o scheduler grava o arquivo de vida a cada ciclo com o Redis', async () => {
    await rm(livenessFile('scheduler'), { force: true });
    const before = Date.now();
    Object.assign(process.env, testEnv());
    const scheduler = await createScheduler();
    try {
      expect((await stat(livenessFile('scheduler'))).mtimeMs).toBeGreaterThanOrEqual(before - 1_000);
    } finally {
      await scheduler.close();
    }
  });
});

describe('GET /health/worker', () => {
  let api: INestApplication;
  const get = () => request(api.getHttpServer()).get('/api/v1/health/worker');
  const beat = (ageMs: number) => redis.set(WORKER_HEARTBEAT_KEY, new Date(Date.now() - ageMs).toISOString());

  beforeAll(async () => {
    api = await createTestApi();
  });
  afterAll(async () => {
    await api.close();
  });

  it('503 sem nenhum heartbeat', async () => {
    const res = await get();
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'degraded', lastHeartbeatAt: null });
  });

  it('503 com heartbeat de mais de 120 s ou ilegível', async () => {
    await beat(121_000);
    expect((await get()).status).toBe(503);
    await redis.set(WORKER_HEARTBEAT_KEY, 'lixo');
    expect((await get()).status).toBe(503);
  });

  it('200 com heartbeat recente, sem pedir sessão', async () => {
    await beat(60_000);
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', lastHeartbeatAt: expect.any(String) });
  });
});
