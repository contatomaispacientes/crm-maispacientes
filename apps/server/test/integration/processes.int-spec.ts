import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApi, createScheduler, createWorker } from '../../src/app/bootstrap';
import { parseEnv } from '../../src/config/env';
import { testEnv } from '../test-api';

describe('[FND-12.1] o mesmo build sobe como api, worker ou scheduler', () => {
  it('[FND-12.1] api escuta numa porta e responde o health', async () => {
    const vars = testEnv();
    Object.assign(process.env, vars);
    const app = await createApi(parseEnv(vars));
    await app.listen(0);
    try {
      const { port } = (app.getHttpServer() as Server).address() as AddressInfo;
      const res = await request(`http://127.0.0.1:${port}`).get('/api/v1/health');
      expect(res.status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('[FND-12.1] worker sobe e encerra', async () => {
    Object.assign(process.env, testEnv());
    const worker = await createWorker();
    await worker.close();
  });

  it('[FND-12.1] scheduler sobe e encerra', async () => {
    Object.assign(process.env, testEnv());
    const scheduler = await createScheduler();
    await scheduler.close();
  });
});
