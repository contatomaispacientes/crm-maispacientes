/**
 * Schema da spec 14 (data-model.md, "Tabelas da spec 14"): autorizações do conector isoladas por
 * agência (RLS), clientes, códigos e tokens como classe Sistema, FKs compostas que amarram a
 * agência, CHECKs, cascatas e o crm_system sem acesso.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { AppPrismaService } from '../../src/prisma/app-prisma.service';
import { rawClient, seedTenants, superClient, type TenantFixture } from '../db';

interface Scope {
  agencyId: string;
  userId: string;
  clientId: string;
  authorizationId: string;
}

let su: PrismaClient;
let system: PrismaClient;
let app: AppPrismaService;
let t: TenantFixture;
let a: Scope;
let b: Scope;

const CHECK = /check constraint/i;
const RLS = /row-level security/i;
const FOREIGN_KEY = /foreign key/i;
const PERMISSION_DENIED = /permission denied/i;
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const HOUR = 3_600_000;

const clientData = (extra: Record<string, unknown> = {}) => ({
  clientId: `cli_${randomUUID()}`,
  clientName: 'Claude',
  redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
  tokenEndpointAuthMethod: 'none',
  ...extra,
});

const codeData = (s: Scope, extra: Record<string, unknown> = {}) => ({
  codeHash: `code_${randomUUID()}`,
  authorizationId: s.authorizationId,
  agencyId: s.agencyId,
  codeChallenge: CHALLENGE,
  redirectUri: 'https://claude.ai/api/mcp/auth_callback',
  resource: 'https://app.exemplo.com.br/api/mcp',
  expiresAt: new Date(Date.now() + 600_000),
  ...extra,
});

const tokenData = (s: Scope, extra: Record<string, unknown> = {}) => ({
  tokenHash: `tok_${randomUUID()}`,
  authorizationId: s.authorizationId,
  agencyId: s.agencyId,
  kind: 'ACCESS' as const,
  familyId: randomUUID(),
  expiresAt: new Date(Date.now() + HOUR),
  ...extra,
});

async function seedScope(agencyId: string): Promise<Scope> {
  const { id: userId } = await su.user.findFirstOrThrow({ where: { agencyId } });
  const { id: clientId } = await su.mcpClient.create({ data: clientData() });
  const { id: authorizationId } = await su.mcpAuthorization.create({ data: { agencyId, userId, clientId } });
  const s = { agencyId, userId, clientId, authorizationId };
  await su.mcpAuthCode.create({ data: codeData(s) });
  await su.mcpToken.create({ data: tokenData(s) });
  return s;
}

const inAgency = <T>(s: Pick<Scope, 'agencyId'>, fn: () => Promise<T>) =>
  runInTenant({ agencyId: s.agencyId }, fn);

beforeAll(async () => {
  su = superClient();
  system = rawClient(inject('systemDatabaseUrl'));
  app = new AppPrismaService({ DATABASE_URL: inject('databaseUrl') });
  t = await seedTenants(su);
  a = await seedScope(t.agencyA);
  b = await seedScope(t.agencyB);
});

afterAll(async () => {
  await app.onModuleDestroy();
  await Promise.all([su.$disconnect(), system.$disconnect()]);
});

describe('[MCP-05.1] RLS das autorizações do conector', () => {
  const readAgencies = async () =>
    (
      await app.db.mcpAuthorization.findMany({
        where: { id: { in: [a.authorizationId, b.authorizationId] } },
      })
    ).map((r) => r.agencyId);

  it('[MCP-05.1] a agência A lê só a própria autorização', async () => {
    expect(await inAgency(a, readAgencies)).toEqual([a.agencyId]);
  });

  it('[MCP-05.1] sem app.agency_id, nenhuma autorização', async () => {
    expect(await readAgencies()).toEqual([]);
  });

  it('[MCP-05.1] a agência A não cria autorização na B', async () => {
    await expect(
      inAgency(a, () =>
        app.db.mcpAuthorization.create({
          data: { agencyId: b.agencyId, userId: b.userId, clientId: b.clientId },
        }),
      ),
    ).rejects.toThrow(RLS);
  });

  it('[MCP-01.7] a agência A não revoga nem apaga a autorização da B', async () => {
    const counts = await inAgency(a, async () => [
      await app.db.mcpAuthorization.updateMany({
        where: { id: b.authorizationId },
        data: { revokedAt: new Date() },
      }),
      await app.db.mcpAuthorization.deleteMany({ where: { agencyId: b.agencyId } }),
    ]);
    expect(counts.map((r) => r.count)).toEqual([0, 0]);
    expect(
      (await su.mcpAuthorization.findUniqueOrThrow({ where: { id: b.authorizationId } })).revokedAt,
    ).toBeNull();
  });

  it('[MCP-01.7] a agência A revoga a própria autorização', async () => {
    const { id: clientId } = await su.mcpClient.create({ data: clientData() });
    const { id } = await su.mcpAuthorization.create({
      data: { agencyId: a.agencyId, userId: a.userId, clientId },
    });
    const saved = await inAgency(a, () =>
      app.db.mcpAuthorization.update({ where: { id }, data: { revokedAt: new Date() } }),
    );
    expect(saved.revokedAt).toBeInstanceOf(Date);
  });
});

describe('[MCP-01.6] clientes, códigos e tokens (classe Sistema)', () => {
  it('[MCP-01.6] o crm_app acha o token pelo HMAC sem tenant e entra na agência dele para ler a autorização', async () => {
    const token = await su.mcpToken.findFirstOrThrow({ where: { authorizationId: a.authorizationId } });
    const found = await app.db.mcpToken.findUnique({ where: { tokenHash: token.tokenHash } });
    expect(found?.agencyId).toBe(a.agencyId);
    const authorization = await runInTenant({ agencyId: found!.agencyId }, () =>
      app.db.mcpAuthorization.findUnique({ where: { id: found!.authorizationId } }),
    );
    expect(authorization?.userId).toBe(a.userId);
  });

  it('[MCP-01.6] o crm_app registra cliente e grava código e token sem tenant', async () => {
    const client = await app.db.mcpClient.create({ data: clientData() });
    expect(client.lastUsedAt).toBeNull();
    await app.db.mcpAuthCode.create({ data: codeData(a) });
    await app.db.mcpToken.create({ data: tokenData(a, { kind: 'REFRESH' }) });
  });

  it('[MCP-05.1] código e token precisam ser da agência da autorização', async () => {
    await expect(su.mcpToken.create({ data: tokenData(a, { agencyId: b.agencyId }) })).rejects.toThrow(
      FOREIGN_KEY,
    );
    await expect(su.mcpAuthCode.create({ data: codeData(a, { agencyId: b.agencyId }) })).rejects.toThrow(
      FOREIGN_KEY,
    );
  });

  it('[MCP-01.3] quem autoriza precisa ser da agência da autorização', async () => {
    await expect(
      su.mcpAuthorization.create({ data: { agencyId: a.agencyId, userId: b.userId, clientId: a.clientId } }),
    ).rejects.toThrow(FOREIGN_KEY);
  });
});

describe('[MCP-01.5] regras das colunas', () => {
  it('[MCP-01.2] cliente: nome de 1 a 100, 1 a 5 endereços, método conhecido e segredo só em client_secret_post', async () => {
    for (const extra of [
      { clientName: '' },
      { clientName: 'x'.repeat(101) },
      { redirectUris: [] },
      { redirectUris: Array.from({ length: 6 }, (_, i) => `http://localhost:${3000 + i}/callback`) },
      { tokenEndpointAuthMethod: 'private_key_jwt' },
      { tokenEndpointAuthMethod: 'client_secret_post' },
      { clientSecretHash: 'hash' },
    ]) {
      await expect(su.mcpClient.create({ data: clientData(extra) }), JSON.stringify(extra)).rejects.toThrow(
        CHECK,
      );
    }
    const confidential = await su.mcpClient.create({
      data: clientData({ tokenEndpointAuthMethod: 'client_secret_post', clientSecretHash: 'hash' }),
    });
    expect(confidential.clientSecretHash).toBe('hash');
  });

  it('[MCP-01.2] client_id público é único', async () => {
    const data = clientData();
    await su.mcpClient.create({ data });
    await expect(su.mcpClient.create({ data: { ...data } })).rejects.toThrow(/unique constraint/i);
  });

  it('[MCP-01.5] autorização só com o escopo crm', async () => {
    const created = await su.mcpAuthorization.create({
      data: { agencyId: a.agencyId, userId: a.userId, clientId: a.clientId },
    });
    expect(created.scopes).toEqual(['crm']);
    for (const scopes of [[], ['crm', 'admin'], ['admin']]) {
      await expect(
        su.mcpAuthorization.create({
          data: { agencyId: a.agencyId, userId: a.userId, clientId: a.clientId, scopes },
        }),
      ).rejects.toThrow(CHECK);
    }
  });

  it('[MCP-01.4] código com desafio S256 e validade depois da criação', async () => {
    await expect(su.mcpAuthCode.create({ data: codeData(a, { codeChallenge: 'curto' }) })).rejects.toThrow(
      CHECK,
    );
    await expect(
      su.mcpAuthCode.create({
        data: codeData(a, { createdAt: new Date(), expiresAt: new Date(Date.now() - 1_000) }),
      }),
    ).rejects.toThrow(CHECK);
  });

  it('[MCP-01.5] token com validade depois da criação; "usado" só na renovação', async () => {
    await expect(
      su.mcpToken.create({
        data: tokenData(a, { createdAt: new Date(), expiresAt: new Date(Date.now() - 1_000) }),
      }),
    ).rejects.toThrow(CHECK);
    await expect(su.mcpToken.create({ data: tokenData(a, { usedAt: new Date() }) })).rejects.toThrow(CHECK);
    const refresh = await su.mcpToken.create({ data: tokenData(a, { kind: 'REFRESH', usedAt: new Date() }) });
    expect(refresh.usedAt).toBeInstanceOf(Date);
  });

  it('[MCP-01.6] apagar a autorização leva códigos e tokens; o cliente com autorização não é apagado', async () => {
    const { id: clientId } = await su.mcpClient.create({ data: clientData() });
    const { id } = await su.mcpAuthorization.create({
      data: { agencyId: a.agencyId, userId: a.userId, clientId },
    });
    const s = { ...a, clientId, authorizationId: id };
    await su.mcpAuthCode.create({ data: codeData(s) });
    await su.mcpToken.create({ data: tokenData(s) });

    await expect(su.mcpClient.delete({ where: { id: clientId } })).rejects.toThrow(FOREIGN_KEY);
    await su.mcpAuthorization.delete({ where: { id } });
    expect(await su.mcpAuthCode.count({ where: { authorizationId: id } })).toBe(0);
    expect(await su.mcpToken.count({ where: { authorizationId: id } })).toBe(0);
    await su.mcpClient.delete({ where: { id: clientId } });
  });

  it('[MCP-01.6] apagar quem autorizou leva as autorizações dele', async () => {
    const { id: userId } = await su.user.create({
      data: {
        agencyId: t.agencyA,
        name: 'Admin temp',
        email: `admin-${randomUUID()}@teste.local`,
        agencyRole: 'ADMIN',
      },
    });
    const { id } = await su.mcpAuthorization.create({
      data: { agencyId: t.agencyA, userId, clientId: a.clientId },
    });
    await su.mcpToken.create({ data: tokenData({ ...a, authorizationId: id }) });
    await su.user.delete({ where: { id: userId } });
    expect(await su.mcpAuthorization.count({ where: { id } })).toBe(0);
    expect(await su.mcpToken.count({ where: { authorizationId: id } })).toBe(0);
  });
});

describe('[MCP-01.5] índices', () => {
  it('[MCP-01.7] autorizações por pessoa e por agência; tokens por autorização, família e validade', async () => {
    const rows = await su.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes
       WHERE schemaname = 'public' AND tablename IN ('mcp_authorizations', 'mcp_tokens', 'mcp_auth_codes')`;
    const def = (name: string) => rows.find((r) => r.indexname === name)?.indexdef ?? '';
    expect(def('mcp_authorizations_user_id_created_at_idx')).toMatch(/\(user_id, created_at DESC\)/);
    expect(def('mcp_authorizations_agency_id_created_at_idx')).toMatch(/\(agency_id, created_at DESC\)/);
    expect(def('mcp_tokens_authorization_id_idx')).toMatch(/\(authorization_id\)/);
    expect(def('mcp_tokens_family_id_idx')).toMatch(/\(family_id\)/);
    expect(def('mcp_tokens_expires_at_idx')).toMatch(/\(expires_at\)/);
    expect(def('mcp_auth_codes_expires_at_idx')).toMatch(/\(expires_at\)/);
  });
});

describe('[MCP-05.1] crm_system sem acesso ao conector', () => {
  type Attempt = (db: PrismaClient) => Promise<unknown>;
  const denied: [string, Attempt][] = [
    ['ler clientes', (db) => db.$queryRaw`SELECT id FROM mcp_clients`],
    ['ler autorizações', (db) => db.$queryRaw`SELECT id FROM mcp_authorizations`],
    ['ler códigos', (db) => db.$queryRaw`SELECT code_hash FROM mcp_auth_codes`],
    ['ler tokens', (db) => db.$queryRaw`SELECT token_hash FROM mcp_tokens`],
    ['apagar tokens', (db) => db.$executeRaw`DELETE FROM mcp_tokens`],
  ];

  it.each(denied)('[MCP-05.1] %s é negado', async (_name, attempt) => {
    await expect(attempt(system)).rejects.toThrow(PERMISSION_DENIED);
  });
});
