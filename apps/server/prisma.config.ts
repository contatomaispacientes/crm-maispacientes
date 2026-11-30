import { defineConfig } from 'prisma/config';

// O CLI do Prisma 7 não lê .env sozinho; sem dependência extra, o Node 24 carrega se existir.
try {
  process.loadEnvFile('.env');
} catch {
  // Sem .env (CI, produção): as variáveis vêm do ambiente.
}

/**
 * Migrations rodam como `crm_owner` (ADR-002): DATABASE_MIGRATE_URL, nunca a URL da aplicação.
 * process.env (e não env()) para o `prisma generate` rodar sem banco, como no CI e em clone novo.
 * Aplicar: `pnpm db:migrate` (migrate deploy). Criar uma nova: `prisma migrate diff` — o
 * `migrate dev` precisa de CREATEDB para o banco de comparação, que o crm_owner não tem.
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env['DATABASE_MIGRATE_URL'] },
});
