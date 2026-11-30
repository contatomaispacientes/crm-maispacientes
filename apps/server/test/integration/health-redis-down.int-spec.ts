import type { INestApplication } from '@nestjs/common';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApi } from '../test-api';

// Redis próprio deste arquivo, para poder derrubá-lo sem afetar os outros testes.
let redis: StartedRedisContainer;
let app: INestApplication;

beforeAll(async () => {
  redis = await new RedisContainer('redis:7-alpine').start();
  app = await createTestApi({ REDIS_URL: redis.getConnectionUrl() });
});

afterAll(async () => {
  await app.close();
});

describe('[FND-12.2] health com Redis fora', () => {
  it('[FND-12.2] 200 enquanto o Redis responde', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health');
    expect(res.status).toBe(200);
  });

  it('[FND-12.2] 503 com redis "error" quando o Redis cai, banco continua "ok"', async () => {
    await redis.stop();
    const res = await request(app.getHttpServer()).get('/api/v1/health');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'degraded', checks: { database: 'ok', redis: 'error' } });
  });
});
