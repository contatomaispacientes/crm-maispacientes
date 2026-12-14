import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { API_PORT, WEB_URL } from './constants';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SERVER_ENV = fileURLToPath(new URL('../../apps/server/.env', import.meta.url));

/**
 * Padrões do `infra/docker-compose.dev.yml` (os mesmos do `apps/server/.env.example`), usados só
 * quando não há `apps/server/.env`. As chaves abaixo são de teste, nunca de produção.
 */
const DEV_DEFAULTS: Record<string, string> = {
  DATABASE_URL: 'postgresql://crm_app:troque-dev-app@127.0.0.1:5434/crmsociais',
  DATABASE_SYSTEM_URL: 'postgresql://crm_system:troque-dev-system@127.0.0.1:5434/crmsociais',
  DATABASE_MIGRATE_URL: 'postgresql://crm_owner:troque-dev-owner@127.0.0.1:5434/crmsociais',
  REDIS_URL: 'redis://127.0.0.1:6381',
  SMTP_URL: 'smtp://127.0.0.1:1026',
  MAIL_FROM: 'Mais Pacientes <nao-responda@crmsociais.local>',
  S3_ENDPOINT: 'http://127.0.0.1:9100',
  S3_REGION: 'us-east-1',
  S3_ACCESS_KEY: 'crm-dev-access',
  S3_SECRET_KEY: 'troque-dev-s3-secret',
  S3_BUCKET_MEDIA: 'crm-media',
  MEDIA_PUBLIC_URL: 'http://127.0.0.1:9100/crm-media',
  HASH_SECRET: 'e2e-hash-secret-somente-para-testes-0001',
  JWT_SECRET: 'e2e-jwt-secret-somente-para-testes-00002',
  TOKEN_ENCRYPTION_KEY: 'e2e0'.repeat(16),
};

/**
 * Ambiente da api do E2E: o `.env` de dev do server (bancos, Redis, RustFS, chaves) com
 * `NODE_ENV=test`, que troca todas as redes pelo publisher e pelos adapters falsos (AGE-NF8,
 * CON-NF2): nenhum teste chama a API de uma rede de verdade. Os apps das redes ficam vazios.
 */
export function serverEnv(): Record<string, string> {
  const file = existsSync(SERVER_ENV) ? parseEnv(readFileSync(SERVER_ENV, 'utf8')) : {};
  const env: Record<string, string> = { ...DEV_DEFAULTS };
  for (const [key, value] of Object.entries(file)) if (value !== undefined && value !== '') env[key] = value;
  for (const key of Object.keys(env)) {
    if (/^(META|TIKTOK|GOOGLE)_/.test(key) || key === 'SENTRY_DSN') delete env[key];
  }
  return {
    ...env,
    NODE_ENV: 'test',
    PORT: String(API_PORT),
    APP_URL: WEB_URL,
    LOG_LEVEL: 'warn',
  };
}
