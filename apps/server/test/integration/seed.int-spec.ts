import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { parseSeedEnv, seed, SEED_AGENCY_ID, SeedError } from '../../prisma/seed';
import { verifyPassword } from '../../src/common/security/password-hasher';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { superClient } from '../db';

const PASSWORD = 'uma-senha-bem-comprida';
const OWNER = 'dona@seed.teste';
const EXAMPLE_EMAILS = ['admin', 'manager', 'editor', 'viewer'].map((u) => `${u}@crmsociais.local`);

describe('seed', () => {
  let db: PrismaClient;

  const env = (over: Record<string, string | undefined> = {}) => ({
    NODE_ENV: 'development',
    DATABASE_URL: inject('databaseUrl'),
    SEED_OWNER_EMAIL: OWNER,
    SEED_OWNER_PASSWORD: PASSWORD,
    ...over,
  });

  const runScript = (over: Record<string, string> = {}) =>
    spawnSync('pnpm exec tsx prisma/seed.ts', {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, ...env(over) },
      shell: true,
      encoding: 'utf8',
    });

  /** Apaga só o que o seed cria: o banco é compartilhado com os outros arquivos de teste. */
  async function clean() {
    await db.locationUser.deleteMany({ where: { agencyId: SEED_AGENCY_ID } });
    await db.location.deleteMany({ where: { agencyId: SEED_AGENCY_ID } });
    await db.user.deleteMany({ where: { agencyId: SEED_AGENCY_ID } });
    await db.agency.deleteMany({ where: { id: SEED_AGENCY_ID } });
  }

  async function snapshot() {
    const where = { agencyId: SEED_AGENCY_ID };
    return {
      agencies: await db.agency.findMany({ where: { id: SEED_AGENCY_ID } }),
      users: await db.user.findMany({ where, orderBy: { email: 'asc' } }),
      locations: await db.location.findMany({ where, orderBy: { name: 'asc' } }),
      links: await db.locationUser.findMany({ where, orderBy: { userId: 'asc' } }),
    };
  }

  beforeAll(() => {
    db = superClient();
  });
  beforeEach(clean);
  afterAll(async () => {
    await clean();
    await db.$disconnect();
  });

  it('[FND-01.5] cria agência, OWNER, duas sub-contas e um usuário de cada papel', async () => {
    await seed(parseSeedEnv(env()));
    const data = await snapshot();

    expect(data.agencies.map((a) => a.name)).toEqual(['Mais Pacientes']);
    expect(data.locations.map((l) => l.name)).toEqual(['Clínica Exemplo A', 'Clínica Exemplo B']);
    expect(Object.fromEntries(data.users.map((u) => [u.email, u.agencyRole]))).toEqual({
      [OWNER]: 'OWNER',
      'admin@crmsociais.local': 'ADMIN',
      'manager@crmsociais.local': 'MEMBER',
      'editor@crmsociais.local': 'MEMBER',
      'viewer@crmsociais.local': 'MEMBER',
    });
    const emailOf = new Map(data.users.map((u) => [u.id, u.email]));
    expect(Object.fromEntries(data.links.map((l) => [emailOf.get(l.userId), l.role]))).toEqual({
      'manager@crmsociais.local': 'MANAGER',
      'editor@crmsociais.local': 'EDITOR',
      'viewer@crmsociais.local': 'VIEWER',
    });
    // A "B" fica sem membros, para o teste manual de isolamento.
    expect(new Set(data.links.map((l) => l.locationId))).toEqual(new Set([data.locations[0]!.id]));
    for (const user of data.users) {
      expect(user.passwordHash).toMatch(/^\$argon2id\$/);
      expect(await verifyPassword(user.passwordHash!, PASSWORD)).toBe(true);
      expect(user.active).toBe(true);
    }
  });

  it('[FND-01.5] rodar duas vezes não duplica nem sobrescreve', async () => {
    await seed(parseSeedEnv(env()));
    const first = await snapshot();
    await seed(parseSeedEnv(env({ SEED_OWNER_PASSWORD: 'outra-senha-bem-comprida' })));
    expect(await snapshot()).toEqual(first);
  });

  it('[FND-01.5] e-mail do OWNER com maiúsculas não cria um segundo usuário', async () => {
    await seed(parseSeedEnv(env()));
    await seed(parseSeedEnv(env({ SEED_OWNER_EMAIL: '  DONA@Seed.Teste ' })));
    expect((await snapshot()).users).toHaveLength(5);
  });

  it('[FND-01.5] em produção cria só a agência e o OWNER', async () => {
    await seed(parseSeedEnv(env({ NODE_ENV: 'production' })));
    const data = await snapshot();
    expect(data.agencies).toHaveLength(1);
    expect(data.users.map((u) => u.email)).toEqual([OWNER]);
    expect(data.locations).toEqual([]);
    expect(data.links).toEqual([]);
  });

  it('[FND-01.5] recusa e-mail de OWNER que já é de outra agência, sem gravar nada', async () => {
    const other = await db.agency.create({ data: { name: 'Outra' } });
    await db.user.create({
      data: { agencyId: other.id, name: 'X', email: OWNER, agencyRole: 'MEMBER' },
    });
    try {
      await expect(seed(parseSeedEnv(env()))).rejects.toThrow(/outra agência/);
      expect((await snapshot()).agencies).toEqual([]);
    } finally {
      await db.user.deleteMany({ where: { agencyId: other.id } });
      await db.agency.delete({ where: { id: other.id } });
    }
  });

  it.each([
    ['curta', 'curta-123', /12 caracteres/],
    ['com o e-mail do OWNER', 'dona@seed.teste-123', /e-mail/],
    ['com a parte local de um usuário de exemplo', 'meu-viewer-secreto', /e-mail/],
    ['longa demais', 'a'.repeat(201), /200/],
    ['ausente', undefined, /obrigatória/],
  ])('[FND-01.5, FND-05.10] recusa senha %s sem mostrar o valor', (_name, password, reason) => {
    let error: unknown;
    try {
      parseSeedEnv(env({ SEED_OWNER_PASSWORD: password }));
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(SeedError);
    const { message } = error as Error;
    expect(message).toContain('SEED_OWNER_PASSWORD');
    expect(message).toMatch(reason);
    if (password) expect(message).not.toContain(password);
  });

  it('[FND-01.5] em produção a senha não é comparada com os e-mails de exemplo', () => {
    expect(() =>
      parseSeedEnv(env({ NODE_ENV: 'production', SEED_OWNER_PASSWORD: 'meu-viewer-secreto' })),
    ).not.toThrow();
  });

  it('[FND-01.5, FND-05.10] o script com senha fraca sai com código 1 e não grava nada', async () => {
    const run = runScript({ SEED_OWNER_PASSWORD: 'fraca-de' });
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/SEED_OWNER_PASSWORD/);
    expect(run.stdout + run.stderr).not.toContain('fraca-de');
    expect((await snapshot()).agencies).toEqual([]);
  });

  it('[FND-01.5] o script do db:seed cria os dados sem logar senha nem e-mail', async () => {
    const run = runScript();
    expect(run.status, run.stderr).toBe(0);
    for (const secret of [PASSWORD, OWNER, ...EXAMPLE_EMAILS]) {
      expect(run.stdout + run.stderr).not.toContain(secret);
    }
    expect((await snapshot()).users).toHaveLength(5);
  });
});
