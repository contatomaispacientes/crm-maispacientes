/**
 * Encerrar o processo com o Redis fora. Um comando que ficou na fila offline do ioredis faz o
 * `quit()` do `Queue.close()` esperar uma reconexão que nunca vem; o fechamento tem prazo.
 */
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication } from '@nestjs/common';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import type { Queue } from 'bullmq';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { MAIL_QUEUE } from '../../src/modules/users/mail-queue';
import { createTestApi } from '../test-api';

let redis: StartedRedisContainer;
let app: INestApplication;

beforeAll(async () => {
  redis = await new RedisContainer('redis:7-alpine').start();
  app = await createTestApi({ REDIS_URL: redis.getConnectionUrl() });
});

afterAll(async () => {
  await redis.stop().catch(() => undefined);
});

it('app.close termina com o Redis fora e um comando pendente na fila', async () => {
  const queue = app.get<Queue>(getQueueToken(MAIL_QUEUE));
  await queue.waitUntilReady();
  await redis.stop();
  // Fica na fila offline do ioredis: sem Redis, nunca responde.
  void queue.add('pendente', {}).catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 200));

  const started = Date.now();
  await app.close();
  expect(Date.now() - started).toBeLessThan(15_000);
}, 30_000);
