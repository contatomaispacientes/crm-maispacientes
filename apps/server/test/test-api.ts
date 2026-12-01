import type { INestApplication } from '@nestjs/common';
import { inject } from 'vitest';
import { createApi } from '../src/app/bootstrap';
import { parseEnv } from '../src/config/env';

export const TEST_APP_URL = 'http://localhost:5173';
export const TEST_JWT_SECRET = 'segredo-de-jwt-so-para-testes-000001';
export const TEST_TOKEN_ENCRYPTION_KEY = 'c3'.repeat(32);

/** Variáveis de teste apontando para os containers da suíte. */
export function testEnv(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    NODE_ENV: 'test',
    APP_URL: TEST_APP_URL,
    DATABASE_URL: inject('databaseUrl'),
    DATABASE_SYSTEM_URL: inject('systemDatabaseUrl'),
    REDIS_URL: inject('redisUrl'),
    SMTP_URL: inject('smtpUrl'),
    MAIL_FROM: 'Mais Pacientes <nao-responda@crmsociais.local>',
    S3_ENDPOINT: inject('s3Endpoint'),
    S3_REGION: 'us-east-1',
    S3_ACCESS_KEY: 'crm-test-access',
    S3_SECRET_KEY: 'crm-test-s3-secret',
    S3_BUCKET_MEDIA: 'crm-media',
    MEDIA_PUBLIC_URL: inject('mediaPublicUrl'),
    HASH_SECRET: 'segredo-de-hmac-so-para-testes-0001',
    JWT_SECRET: TEST_JWT_SECRET,
    TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY,
    ...overrides,
  };
}

/** A mesma api do main.api (createApi + configureApi), inicializada e sem ocupar porta. */
export async function createTestApi(overrides: Record<string, string> = {}): Promise<INestApplication> {
  const vars = testEnv(overrides);
  Object.assign(process.env, vars);
  const app = await createApi(parseEnv(vars));
  await app.init();
  return app;
}
