import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApi, TEST_APP_URL } from '../test-api';

let app: INestApplication;
const http = () => request(app.getHttpServer());

beforeAll(async () => {
  app = await createTestApi();
});

afterAll(async () => {
  await app.close();
});

describe('[FND-12.2] GET /api/v1/health', () => {
  it('[FND-12.2] 200 com banco e Redis no ar', async () => {
    const res = await http().get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', checks: { database: 'ok', redis: 'ok' } });
  });

  it('[FND-12.2] rotas só existem sob o prefixo /api/v1', async () => {
    const res = await http().get('/health');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'NOT_FOUND', message: 'Recurso não encontrado' } });
  });
});

describe('[FND-07.5] corpo JSON limitado a 1 MB', () => {
  const MB = 1024 * 1024;

  it('[FND-07.5] acima de 1 MB → 413 PAYLOAD_TOO_LARGE no formato da API', async () => {
    const res = await http()
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ blob: 'x'.repeat(MB) }));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('[FND-07.5] abaixo do limite o corpo passa e segue para o roteamento', async () => {
    const res = await http()
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ blob: 'x'.repeat(MB - 1024) }));
    expect(res.status).toBe(404);
  });

  it('[FND-08.1] JSON malformado → 400 VALIDATION_ERROR', async () => {
    const res = await http().post('/api/v1/health').set('Content-Type', 'application/json').send('{"a": ');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: { code: 'VALIDATION_ERROR', message: 'JSON inválido' } });
  });
});

describe('[FND-NF4] cabeçalhos de segurança e CORS', () => {
  it('[FND-NF4] helmet: nosniff, HSTS, sem X-Powered-By', async () => {
    const res = await http().get('/api/v1/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toContain('max-age=');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('[FND-NF4] CORS libera só a origem do app, com credenciais', async () => {
    const allowed = await http()
      .options('/api/v1/health')
      .set('Origin', TEST_APP_URL)
      .set('Access-Control-Request-Method', 'GET');
    expect(allowed.headers['access-control-allow-origin']).toBe(TEST_APP_URL);
    expect(allowed.headers['access-control-allow-credentials']).toBe('true');

    const other = await http()
      .options('/api/v1/health')
      .set('Origin', 'https://site-malicioso.example')
      .set('Access-Control-Request-Method', 'GET');
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('[FND-13.3] requestId', () => {
  it('[FND-13.3] toda resposta traz x-request-id', async () => {
    const res = await http().get('/api/v1/health');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('[FND-13.2] documentação OpenAPI fora de produção', () => {
  it('[FND-13.2] /api/docs responde em NODE_ENV=test', async () => {
    const res = await http().get('/api/docs');
    expect(res.status).toBe(200);
    expect(res.text).toContain('swagger');
  });
});
