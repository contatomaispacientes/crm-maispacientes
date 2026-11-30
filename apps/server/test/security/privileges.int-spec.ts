import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { rawClient, seedTenants, superClient } from '../db';

let appRole: PrismaClient;
let systemRole: PrismaClient;
let su: PrismaClient;

beforeAll(async () => {
  su = superClient();
  await seedTenants(su);
  appRole = rawClient(inject('databaseUrl'));
  systemRole = rawClient(inject('systemDatabaseUrl'));
});

afterAll(async () => {
  await Promise.all([appRole.$disconnect(), systemRole.$disconnect(), su.$disconnect()]);
});

const PERMISSION_DENIED = /permission denied|must be owner/i;

// Cada caso usa o template tag do Prisma (sem interpolação): nem os testes usam as APIs Unsafe (ADR-004).
type Attempt = (db: PrismaClient) => Promise<unknown>;

describe('[FND-08.5] crm_app não altera a estrutura do banco', () => {
  const cases: [string, Attempt][] = [
    ['CREATE TABLE', (db) => db.$executeRaw`CREATE TABLE invasora (id int)`],
    ['ALTER TABLE', (db) => db.$executeRaw`ALTER TABLE assets ADD COLUMN invasora int`],
    ['DROP TABLE', (db) => db.$executeRaw`DROP TABLE assets`],
    ['TRUNCATE', (db) => db.$executeRaw`TRUNCATE assets`],
    ['desligar o RLS', (db) => db.$executeRaw`ALTER TABLE assets DISABLE ROW LEVEL SECURITY`],
    ['apagar a política', (db) => db.$executeRaw`DROP POLICY tenant_isolation ON assets`],
    ['CREATE FUNCTION', (db) => db.$executeRaw`CREATE FUNCTION f() RETURNS int AS 'SELECT 1' LANGUAGE sql`],
  ];

  it.each(cases)('[FND-08.5] %s é negado', async (_name, attempt) => {
    await expect(attempt(appRole)).rejects.toThrow(PERMISSION_DENIED);
  });

  it('[FND-08.5] crm_app não lê nem escreve o histórico de migrations', async () => {
    await expect(appRole.$queryRaw`SELECT count(*) FROM _prisma_migrations`).rejects.toThrow(
      PERMISSION_DENIED,
    );
  });

  it('[FND-06.4] crm_app não consegue desligar o RLS na própria sessão', async () => {
    // Para quem não tem BYPASSRLS, row_security=off faz a consulta falhar em vez de mostrar tudo.
    await expect(
      appRole.$transaction([
        appRole.$executeRaw`SET LOCAL row_security = off`,
        appRole.$queryRaw`SELECT count(*) FROM assets`,
      ]),
    ).rejects.toThrow(/row-level security|row_security/i);
  });

  it('[FND-08.5] atributos do role: não é superusuário, não ignora RLS, não cria banco nem role', async () => {
    const [role] = await su.$queryRaw<
      { rolsuper: boolean; rolbypassrls: boolean; rolcreatedb: boolean; rolcreaterole: boolean }[]
    >`SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = 'crm_app'`;
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false });
  });
});

describe('[FND-06.6] crm_system: vê tudo, não escreve nada', () => {
  it('[FND-06.6] ignora o RLS (enxerga todas as sub-contas)', async () => {
    const [row] = await systemRole.$queryRaw<
      { n: bigint }[]
    >`SELECT count(DISTINCT location_id) AS n FROM assets`;
    expect(Number(row?.n)).toBeGreaterThanOrEqual(3);
  });

  const cases: [string, Attempt][] = [
    [
      'INSERT',
      (db) =>
        db.$executeRaw`INSERT INTO agencies (id, name, updated_at) VALUES (gen_random_uuid(), 'x', now())`,
    ],
    ['UPDATE', (db) => db.$executeRaw`UPDATE assets SET file_name = 'x'`],
    ['DELETE', (db) => db.$executeRaw`DELETE FROM assets`],
    ['CREATE TABLE', (db) => db.$executeRaw`CREATE TABLE invasora (id int)`],
  ];

  it.each(cases)('[FND-06.6] %s é negado', async (_name, attempt) => {
    await expect(attempt(systemRole)).rejects.toThrow(PERMISSION_DENIED);
  });
});
