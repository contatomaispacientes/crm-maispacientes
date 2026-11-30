import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApi } from '../test-api';

let app: INestApplication;

beforeAll(async () => {
  app = await createTestApi({ NODE_ENV: 'production', LOG_LEVEL: 'silent' });
});

afterAll(async () => {
  await app.close();
});

describe('[FND-13.2] produção', () => {
  it('[FND-13.2] /api/docs não existe com NODE_ENV=production', async () => {
    const res = await request(app.getHttpServer()).get('/api/docs');
    expect(res.status).toBe(404);
  });

  it('[FND-12.2] health continua respondendo', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health');
    expect(res.status).toBe(200);
  });
});
