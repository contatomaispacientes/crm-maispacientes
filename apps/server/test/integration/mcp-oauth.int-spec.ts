/**
 * Spec 14, seção 3.7 (parte OAuth): metadados, registro dinâmico, authorize, consentimento,
 * token com PKCE, rotação com detecção de reuso, revogação, quem autorizou desativado ou
 * rebaixado, conexões da agência, limites e limpeza diária.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { type INestApplication, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { RATE_LIMITS } from '@crmsociais/shared';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { McpCleanupService } from '../../src/modules/mcp-auth/mcp-cleanup.service';
import { McpTokenService } from '../../src/modules/mcp-auth/mcp-token.service';
import { AppPrismaService } from '../../src/prisma/app-prisma.service';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_APP_URL, TEST_JWT_SECRET } from '../test-api';

const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const RESOURCE = `${TEST_APP_URL}/api/mcp`;
const ISSUER = `${TEST_APP_URL}/api/mcp-oauth`;

let app: INestApplication;
let db: PrismaClient;
let redis: Redis;
let ids: TenantFixture;
let tokens: McpTokenService;

interface Person {
  id: string;
  agencyId: string;
  agencyRole: 'OWNER' | 'ADMIN' | 'MEMBER';
}
let owner: Person;
let admin: Person;
let member: Person;
let ownerB: Person;

let ipCounter = 0;
/** Um IP por teste: os limites por IP de um teste não vazam para o outro. */
let ip = '198.51.100.1';

const http = () => request(app.getHttpServer());
const jwt = (p: Person) =>
  new JwtService().sign(
    { sub: p.id, agencyId: p.agencyId, agencyRole: p.agencyRole, scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
const asUser = (p: Person, req: request.Test) => req.set('Authorization', `Bearer ${jwt(p)}`);

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

async function newPerson(agencyId: string, agencyRole: Person['agencyRole']): Promise<Person> {
  const user = await db.user.create({
    data: {
      agencyId,
      agencyRole,
      name: `Pessoa ${agencyRole}`,
      email: `${randomUUID()}@teste.local`,
      passwordHash: 'hash-de-mentira',
    },
  });
  return { id: user.id, agencyId, agencyRole };
}

async function register(redirectUris: string[] = [CLAUDE_CALLBACK], extra: object = {}) {
  return http()
    .post('/api/mcp-oauth/register')
    .set('X-Forwarded-For', ip)
    .send({ client_name: 'Claude', redirect_uris: redirectUris, ...extra });
}

async function registered(redirectUris?: string[]): Promise<string> {
  const res = await register(redirectUris);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.client_id as string;
}

function authorize(query: Record<string, string>) {
  return http().get('/api/mcp-oauth/authorize').set('X-Forwarded-For', ip).query(query);
}

/** authorize válido; devolve o id do pedido da tela. */
async function startAuthorization(
  clientId: string,
  challenge: string,
  redirectUri = CLAUDE_CALLBACK,
  state = 'estado-1',
): Promise<string> {
  const res = await authorize({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    scope: 'crm',
    resource: RESOURCE,
  });
  expect(res.status, res.text).toBe(302);
  const location = new URL(res.headers.location as string);
  expect(`${location.origin}${location.pathname}`).toBe(`${TEST_APP_URL}/mcp/autorizar`);
  expect([...location.searchParams.keys()]).toEqual(['pedido']);
  return location.searchParams.get('pedido')!;
}

const approve = (p: Person, requestId: string) =>
  asUser(p, http().post(`/api/v1/mcp/requests/${requestId}/approve`));

/** Fluxo até o código. */
async function codeFor(p: Person, clientId: string, redirectUri = CLAUDE_CALLBACK) {
  const { verifier, challenge } = pkce();
  const requestId = await startAuthorization(clientId, challenge, redirectUri);
  const res = await approve(p, requestId);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const url = new URL(res.body.redirectUrl as string);
  expect(url.searchParams.get('state')).toBe('estado-1');
  return { code: url.searchParams.get('code')!, verifier, redirectUrl: url };
}

function tokenCall(body: Record<string, string>) {
  return http().post('/api/mcp-oauth/token').set('X-Forwarded-For', ip).type('form').send(body);
}

const exchange = (clientId: string, code: string, verifier: string, redirectUri = CLAUDE_CALLBACK) =>
  tokenCall({
    grant_type: 'authorization_code',
    client_id: clientId,
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
    resource: RESOURCE,
  });

const refresh = (clientId: string, refreshToken: string) =>
  tokenCall({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken });

/** Fluxo completo: devolve o cliente e o par de tokens. */
async function connect(p: Person = owner) {
  const clientId = await registered();
  const { code, verifier } = await codeFor(p, clientId);
  const res = await exchange(clientId, code, verifier);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return {
    clientId,
    access: res.body.access_token as string,
    refresh: res.body.refresh_token as string,
  };
}

const expectOAuthError = (res: request.Response, error: string, status = 400) => {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error).toBe(error);
  expect(typeof res.body.error_description).toBe('string');
  expect(res.headers['cache-control']).toBe('no-store');
};

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
  tokens = app.get(McpTokenService);
});

beforeEach(async () => {
  await redis.flushdb();
  ip = `198.51.100.${(ipCounter++ % 250) + 1}`;
  ids = await seedTenants(db);
  owner = await newPerson(ids.agencyA, 'OWNER');
  admin = await newPerson(ids.agencyA, 'ADMIN');
  member = await newPerson(ids.agencyA, 'MEMBER');
  ownerB = await newPerson(ids.agencyB, 'OWNER');
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[MCP-01.1] metadados', () => {
  it('[MCP-01.1] RFC 9728 do recurso, com URLs absolutas a partir de APP_URL', async () => {
    for (const path of [
      '/.well-known/oauth-protected-resource/api/mcp',
      '/.well-known/oauth-protected-resource',
    ]) {
      const res = await http().get(path);
      expect(res.status, path).toBe(200);
      expect(res.body).toMatchObject({
        resource: RESOURCE,
        authorization_servers: [ISSUER],
        scopes_supported: ['crm'],
      });
    }
  });

  it('[MCP-01.1] RFC 8414 do servidor de autorização, sem CIMD', async () => {
    for (const path of [
      '/.well-known/oauth-authorization-server/api/mcp-oauth',
      '/.well-known/oauth-authorization-server',
    ]) {
      const res = await http().get(path);
      expect(res.status, path).toBe(200);
      expect(res.body).toMatchObject({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        registration_endpoint: `${ISSUER}/register`,
        revocation_endpoint: `${ISSUER}/revoke`,
        code_challenge_methods_supported: ['S256'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
        scopes_supported: ['crm'],
      });
      expect(res.body).not.toHaveProperty('client_id_metadata_document_supported');
    }
  });

  it('[MCP-01.1] as rotas novas ficam fora do prefixo /api/v1', async () => {
    expect((await http().get('/api/v1/.well-known/oauth-authorization-server')).status).toBe(404);
    expect((await http().post('/api/v1/api/mcp-oauth/register').send({})).status).toBe(404);
  });
});

describe('[MCP-01.2] registro dinâmico', () => {
  it('[MCP-01.2] aceita o retorno do Claude e o local em qualquer porta; ignora metadados desconhecidos', async () => {
    const res = await register(
      [CLAUDE_CALLBACK, 'http://localhost:53682/callback', 'http://127.0.0.1/callback'],
      {
        logo_uri: 'https://exemplo.com/logo.png',
        client_uri: 'https://claude.ai',
      },
    );
    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({
      client_name: 'Claude',
      token_endpoint_auth_method: 'none',
      response_types: ['code'],
      scope: 'crm',
    });
    expect(res.body.client_id).toMatch(/^mcpc_/);
    expect(res.body).not.toHaveProperty('client_secret');
    const row = await db.mcpClient.findUniqueOrThrow({ where: { clientId: res.body.client_id } });
    expect(row.redirectUris).toHaveLength(3);
  });

  it.each([
    'https://evil.example/callback',
    'https://claude.ai/api/mcp/auth_callback/../x',
    'http://localhost.evil.example/callback',
    'javascript:alert(1)',
  ])('[MCP-01.2] recusa %s com invalid_redirect_uri', async (uri) => {
    expectOAuthError(await register([CLAUDE_CALLBACK, uri]), 'invalid_redirect_uri');
    expect(await db.mcpClient.count({ where: { redirectUris: { has: uri } } })).toBe(0);
  });

  it('[MCP-01.2] client_secret_post recebe segredo, guardado só como HMAC', async () => {
    const res = await register([CLAUDE_CALLBACK], { token_endpoint_auth_method: 'client_secret_post' });
    expect(res.status).toBe(201);
    const secret = res.body.client_secret as string;
    const row = await db.mcpClient.findUniqueOrThrow({ where: { clientId: res.body.client_id } });
    expect(row.clientSecretHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.clientSecretHash).not.toContain(secret);

    // Sem o segredo, o token recusa como cliente inválido.
    const { code, verifier } = await codeFor(owner, res.body.client_id);
    expectOAuthError(await exchange(res.body.client_id, code, verifier), 'invalid_client', 401);
  });
});

describe('[MCP-01.3][MCP-01.4][MCP-01.5] fluxo ponta a ponta', () => {
  it('[MCP-01.3][MCP-01.4][MCP-01.5][MCP-01.6] registro, authorize, consentimento, token e verificação', async () => {
    const clientId = await registered();
    const { verifier, challenge } = pkce();
    const requestId = await startAuthorization(clientId, challenge);

    const view = await asUser(owner, http().get(`/api/v1/mcp/requests/${requestId}`));
    expect(view.status).toBe(200);
    expect(view.body).toEqual({
      id: requestId,
      clientName: 'Claude',
      redirectHost: 'claude.ai',
      loopbackOnly: false,
      user: { name: 'Pessoa OWNER', agencyRole: 'OWNER' },
      canAuthorize: true,
    });

    const decision = await approve(owner, requestId);
    expect(decision.status).toBe(200);
    const back = new URL(decision.body.redirectUrl as string);
    expect(`${back.origin}${back.pathname}`).toBe(CLAUDE_CALLBACK);
    const code = back.searchParams.get('code')!;

    const res = await exchange(clientId, code, verifier);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'crm' });
    expect(res.body.access_token).toMatch(/^crm_mcp_[A-Za-z0-9_-]{43}$/);
    expect(res.body.refresh_token).toMatch(/^crm_mcpr_[A-Za-z0-9_-]{43}$/);

    const identity = await tokens.verify(res.body.access_token as string);
    const authorization = await db.mcpAuthorization.findFirstOrThrow({ where: { userId: owner.id } });
    expect(identity).toEqual({ authorizationId: authorization.id, userId: owner.id, agencyId: ids.agencyA });
    expect(authorization.lastUsedAt).not.toBeNull();
    // O refresh nunca serve como token de acesso.
    expect(await tokens.verify(res.body.refresh_token as string)).toBeNull();

    // MCP-01.6: só o HMAC fica no banco.
    const stored = await db.mcpToken.findMany({ where: { authorizationId: authorization.id } });
    expect(stored.map((t) => t.kind).sort()).toEqual(['ACCESS', 'REFRESH']);
    const dump =
      JSON.stringify(stored) +
      JSON.stringify(await db.mcpAuthCode.findMany({ where: { authorizationId: authorization.id } }));
    for (const secret of [res.body.access_token, res.body.refresh_token, code, verifier]) {
      expect(dump).not.toContain(secret);
    }
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'mcp.authorized', entityId: authorization.id },
    });
    expect(audit.userId).toBe(owner.id);

    // O pedido é de uso único.
    expect((await approve(owner, requestId)).status).toBe(404);
  });

  it('[MCP-01.3] ADMIN também autoriza', async () => {
    const { access } = await connect(admin);
    expect((await tokens.verify(access))?.userId).toBe(admin.id);
  });

  it('[MCP-01.3] MEMBER vê o pedido sem poder autorizar, e nada é emitido', async () => {
    const clientId = await registered();
    const { challenge } = pkce();
    const requestId = await startAuthorization(clientId, challenge);
    const view = await asUser(member, http().get(`/api/v1/mcp/requests/${requestId}`));
    expect(view.status).toBe(200);
    expect(view.body.canAuthorize).toBe(false);
    for (const action of ['approve', 'deny']) {
      const res = await asUser(member, http().post(`/api/v1/mcp/requests/${requestId}/${action}`));
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('MCP_OWNER_OR_ADMIN_REQUIRED');
    }
    expect(await db.mcpAuthorization.count({ where: { agencyId: ids.agencyA } })).toBe(0);
    // O pedido segue de pé para quem pode autorizar.
    expect((await approve(owner, requestId)).status).toBe(200);
  });

  it('[MCP-01.3] OWNER rebaixado depois do login não autoriza (papel relido do banco)', async () => {
    const clientId = await registered();
    const requestId = await startAuthorization(clientId, pkce().challenge);
    await db.user.update({ where: { id: owner.id }, data: { agencyRole: 'MEMBER' } });
    expect((await approve(owner, requestId)).body.error.code).toBe('MCP_OWNER_OR_ADMIN_REQUIRED');
  });

  it('[MCP-01.3] "Cancelar" devolve access_denied com o state e consome o pedido', async () => {
    const clientId = await registered();
    const requestId = await startAuthorization(clientId, pkce().challenge);
    const res = await asUser(owner, http().post(`/api/v1/mcp/requests/${requestId}/deny`));
    expect(res.status).toBe(200);
    const back = new URL(res.body.redirectUrl as string);
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('state')).toBe('estado-1');
    expect(back.searchParams.get('code')).toBeNull();
    expect((await approve(owner, requestId)).status).toBe(404);
    expect(await db.mcpAuthorization.count({ where: { agencyId: ids.agencyA } })).toBe(0);
  });

  it('[MCP-01.3] pedido inexistente ou vencido → 404 MCP_REQUEST_NOT_FOUND', async () => {
    const res = await asUser(owner, http().get(`/api/v1/mcp/requests/${'A'.repeat(43)}`));
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('MCP_REQUEST_NOT_FOUND');
    const clientId = await registered();
    const requestId = await startAuthorization(clientId, pkce().challenge);
    expect(await redis.pttl(`mcp:auth-request:${requestId}`)).toBeGreaterThan(9 * 60_000);
    await redis.del(`mcp:auth-request:${requestId}`);
    expect((await approve(owner, requestId)).status).toBe(404);
  });
});

describe('[MCP-01.4] authorize e troca do código', () => {
  it('[MCP-01.4] cliente desconhecido ou retorno não registrado → página de erro, sem redirecionar', async () => {
    const clientId = await registered();
    const base = {
      response_type: 'code',
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
      state: 's',
    };
    for (const query of [
      { ...base, client_id: 'mcpc_inexistente', redirect_uri: CLAUDE_CALLBACK },
      { ...base, client_id: clientId, redirect_uri: 'https://claude.com/api/mcp/auth_callback' },
      { ...base, client_id: clientId, redirect_uri: 'https://evil.example/cb' },
    ]) {
      const res = await authorize(query);
      expect(res.status).toBe(400);
      expect(res.headers.location).toBeUndefined();
      expect(res.headers['content-type']).toMatch(/text\/html/);
      expect(res.text).toContain('Não foi possível conectar o Claude');
    }
  });

  it.each([
    [{ response_type: 'token' }, 'unsupported_response_type'],
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge: 'curto' }, 'invalid_request'],
    [{ scope: 'admin' }, 'invalid_scope'],
    [{ resource: 'https://outro.example/api/mcp' }, 'invalid_target'],
  ])('[MCP-01.4] %o volta ao cliente com %s e o state', async (override, error) => {
    const clientId = await registered();
    const res = await authorize({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: CLAUDE_CALLBACK,
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
      state: 'estado-x',
      ...override,
    });
    expect(res.status).toBe(302);
    const back = new URL(res.headers.location as string);
    expect(`${back.origin}${back.pathname}`).toBe(CLAUDE_CALLBACK);
    expect(back.searchParams.get('error')).toBe(error);
    expect(back.searchParams.get('state')).toBe('estado-x');
  });

  it('[MCP-01.4] PKCE errado → invalid_grant, e o código não vale mais nem com o certo', async () => {
    const clientId = await registered();
    const { code, verifier } = await codeFor(owner, clientId);
    expectOAuthError(await exchange(clientId, code, pkce().verifier), 'invalid_grant');
    expectOAuthError(await exchange(clientId, code, verifier), 'invalid_grant');
    expect(await db.mcpToken.count({ where: { agencyId: ids.agencyA } })).toBe(0);
  });

  it('[MCP-01.4][MCP-01.5] código reapresentado → invalid_grant e a conexão cai', async () => {
    const clientId = await registered();
    const { code, verifier } = await codeFor(owner, clientId);
    const first = await exchange(clientId, code, verifier);
    expect(first.status).toBe(200);
    expectOAuthError(await exchange(clientId, code, verifier), 'invalid_grant');
    expect(await tokens.verify(first.body.access_token as string)).toBeNull();
    const authorization = await db.mcpAuthorization.findFirstOrThrow({ where: { userId: owner.id } });
    expect(authorization.revokedAt).not.toBeNull();
    expect(
      await db.auditLog.count({ where: { action: 'mcp.token_reuse_detected', entityId: authorization.id } }),
    ).toBe(1);
  });

  it('[MCP-01.4] código vencido (10 min) → invalid_grant', async () => {
    const clientId = await registered();
    const { code, verifier } = await codeFor(owner, clientId);
    const row = await db.mcpAuthCode.findFirstOrThrow({ where: { agencyId: ids.agencyA } });
    expect(Math.abs(row.expiresAt.getTime() - row.createdAt.getTime() - 10 * 60_000)).toBeLessThan(5_000);
    await db.mcpAuthCode.update({
      where: { codeHash: row.codeHash },
      data: { createdAt: new Date(Date.now() - 20 * 60_000), expiresAt: new Date(Date.now() - 1_000) },
    });
    expectOAuthError(await exchange(clientId, code, verifier), 'invalid_grant');
  });

  it('[MCP-01.4] redirect_uri diferente do pedido, outro cliente ou outro recurso → invalid_grant', async () => {
    const clientId = await registered([CLAUDE_CALLBACK, 'http://localhost/callback']);
    const other = await registered();
    for (const attempt of [
      (code: string, verifier: string) => exchange(clientId, code, verifier, 'http://localhost/callback'),
      (code: string, verifier: string) => exchange(other, code, verifier),
      (code: string, verifier: string) =>
        tokenCall({
          grant_type: 'authorization_code',
          client_id: clientId,
          code,
          code_verifier: verifier,
          redirect_uri: CLAUDE_CALLBACK,
          resource: 'https://outro.example/api/mcp',
        }),
    ]) {
      const { code, verifier } = await codeFor(owner, clientId);
      expectOAuthError(await attempt(code, verifier), 'invalid_grant');
    }
  });

  it('[MCP-01.4] retorno local: casa sem a porta no authorize, e exato no token (mcpRedirectUriMatches)', async () => {
    const clientId = await registered(['http://localhost/callback']);
    const withPort = 'http://localhost:53123/callback';
    const { code, verifier, redirectUrl } = await codeFor(owner, clientId, withPort);
    expect(redirectUrl.port).toBe('53123');
    const requestView = await db.mcpAuthCode.findFirstOrThrow({ where: { agencyId: ids.agencyA } });
    expect(requestView.redirectUri).toBe(withPort);
    // Sem a porta (ou com outra) não é o mesmo endereço do pedido.
    expectOAuthError(await exchange(clientId, code, verifier, 'http://localhost/callback'), 'invalid_grant');

    const second = await codeFor(owner, clientId, withPort);
    expect((await exchange(clientId, second.code, second.verifier, withPort)).status).toBe(200);

    // Outro caminho ou outro host local não casa.
    for (const uri of ['http://localhost:53123/outro', 'http://127.0.0.1:53123/callback']) {
      const res = await authorize({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: uri,
        code_challenge: pkce().challenge,
        code_challenge_method: 'S256',
      });
      expect(res.status, uri).toBe(400);
    }
  });

  it('[MCP-01.4] corpo do token inválido ou tipo desconhecido', async () => {
    expectOAuthError(await tokenCall({ grant_type: 'password', client_id: 'x' }), 'unsupported_grant_type');
    expectOAuthError(await tokenCall({ grant_type: 'authorization_code' }), 'invalid_request');
    expectOAuthError(
      await tokenCall({
        grant_type: 'authorization_code',
        client_id: 'mcpc_nao_existe',
        code: 'c',
        code_verifier: pkce().verifier,
        redirect_uri: CLAUDE_CALLBACK,
      }),
      'invalid_client',
      401,
    );
  });
});

describe('[MCP-01.5] renovação', () => {
  it('[MCP-01.5] renovação com rotação: par novo, o antigo vira usado', async () => {
    const { clientId, refresh: first } = await connect();
    const res = await refresh(clientId, first);
    expect(res.status).toBe(200);
    expect(res.body.refresh_token).not.toBe(first);
    expect(await tokens.verify(res.body.access_token as string)).not.toBeNull();
    const rows = await db.mcpToken.findMany({ where: { agencyId: ids.agencyA, kind: 'REFRESH' } });
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.familyId)).size).toBe(1);
    expect(rows.filter((r) => r.usedAt !== null)).toHaveLength(1);
    const lifetime = rows[0]!.expiresAt.getTime() - rows[0]!.createdAt.getTime();
    expect(Math.round(lifetime / 86_400_000)).toBe(30);
  });

  it('[MCP-01.5] reuso de renovação já usada revoga a autorização inteira', async () => {
    const { clientId, refresh: first, access } = await connect();
    const warn = vi.spyOn(Logger.prototype, 'warn');
    const rotated = await refresh(clientId, first);
    expect(rotated.status).toBe(200);
    expectOAuthError(await refresh(clientId, first), 'invalid_grant');

    for (const token of [access, rotated.body.access_token as string])
      expect(await tokens.verify(token)).toBeNull();
    expectOAuthError(await refresh(clientId, rotated.body.refresh_token as string), 'invalid_grant');
    const authorization = await db.mcpAuthorization.findFirstOrThrow({ where: { userId: owner.id } });
    expect(authorization.revokedAt).not.toBeNull();
    expect(await db.mcpToken.count({ where: { authorizationId: authorization.id } })).toBe(0);
    const actions = (await db.auditLog.findMany({ where: { entityId: authorization.id } })).map(
      (a) => a.action,
    );
    expect(actions).toEqual(expect.arrayContaining(['mcp.token_reuse_detected', 'mcp.revoked']));
    // MCP-05.5: o aviso leva só ids.
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('mcp.token_reuse_detected');
    expect(logged).not.toContain(first);
  });

  it('[MCP-01.5] renovação de outro cliente é recusada sem derrubar a conexão', async () => {
    const { refresh: token, access } = await connect();
    const other = await registered();
    expectOAuthError(await refresh(other, token), 'invalid_grant');
    expect(await tokens.verify(access)).not.toBeNull();
  });

  it('[MCP-01.5] renovação vencida → invalid_grant', async () => {
    const { clientId, refresh: token } = await connect();
    await db.mcpToken.updateMany({
      where: { agencyId: ids.agencyA, kind: 'REFRESH' },
      data: { createdAt: new Date(Date.now() - 40 * 86_400_000), expiresAt: new Date(Date.now() - 1_000) },
    });
    expectOAuthError(await refresh(clientId, token), 'invalid_grant');
  });

  it('[MCP-01.5] token de acesso vencido não vale', async () => {
    const { access } = await connect();
    await db.mcpToken.updateMany({
      where: { agencyId: ids.agencyA, kind: 'ACCESS' },
      data: { createdAt: new Date(Date.now() - 2 * 3_600_000), expiresAt: new Date(Date.now() - 1_000) },
    });
    expect(await tokens.verify(access)).toBeNull();
  });

  it('[MCP-01.6] last_used_at gravado no máximo uma vez por minuto', async () => {
    const { access } = await connect();
    await tokens.verify(access);
    const before = await db.mcpAuthorization.findFirstOrThrow({ where: { userId: owner.id } });
    await tokens.verify(access);
    const after = await db.mcpAuthorization.findFirstOrThrow({ where: { userId: owner.id } });
    expect(after.lastUsedAt).toEqual(before.lastUsedAt);
    await db.mcpAuthorization.update({
      where: { id: before.id },
      data: { lastUsedAt: new Date(Date.now() - 5 * 60_000) },
    });
    await tokens.verify(access);
    const refreshed = await db.mcpAuthorization.findFirstOrThrow({ where: { userId: owner.id } });
    expect(refreshed.lastUsedAt!.getTime()).toBeGreaterThan(Date.now() - 10_000);
  });

  it.each(['', 'qualquer', 'crm_mcp_curto', `crm_mcp_${'A'.repeat(43)}`])(
    '[MCP-01.6] token que não foi emitido aqui (%s) → null',
    async (token) => {
      expect(await tokens.verify(token)).toBeNull();
    },
  );
});

describe('[MCP-01.6] revogação', () => {
  it('[MCP-01.6] RFC 7009: revogar a renovação derruba a conexão; desconhecido responde 200', async () => {
    const { clientId, refresh: token, access } = await connect();
    const unknown = await http()
      .post('/api/mcp-oauth/revoke')
      .set('X-Forwarded-For', ip)
      .type('form')
      .send({ token: 'nao-e-token', client_id: clientId });
    expect(unknown.status).toBe(200);

    const res = await http()
      .post('/api/mcp-oauth/revoke')
      .set('X-Forwarded-For', ip)
      .type('form')
      .send({ token, token_type_hint: 'refresh_token', client_id: clientId });
    expect(res.status).toBe(200);
    expect(await tokens.verify(access)).toBeNull();
    const authorization = await db.mcpAuthorization.findFirstOrThrow({ where: { userId: owner.id } });
    expect(authorization.revokedAt).not.toBeNull();
    expect(await db.auditLog.count({ where: { action: 'mcp.revoked', entityId: authorization.id } })).toBe(1);
  });

  it('[MCP-01.6] revogar só o token de acesso mantém a conexão', async () => {
    const { clientId, refresh: token, access } = await connect();
    const res = await http()
      .post('/api/mcp-oauth/revoke')
      .set('X-Forwarded-For', ip)
      .type('form')
      .send({ token: access, client_id: clientId });
    expect(res.status).toBe(200);
    expect(await tokens.verify(access)).toBeNull();
    expect((await refresh(clientId, token)).status).toBe(200);
  });

  it('[MCP-01.6] quem autorizou desativado → tokens param e a conexão é revogada', async () => {
    const { access } = await connect(admin);
    const res = await asUser(owner, http().post(`/api/v1/users/${admin.id}/deactivate`));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await tokens.verify(access)).toBeNull();
    const authorization = await db.mcpAuthorization.findFirstOrThrow({ where: { userId: admin.id } });
    expect(authorization.revokedAt).not.toBeNull();
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'mcp.revoked', entityId: authorization.id },
    });
    expect(audit.data).toMatchObject({ reason: 'user_deactivated' });
  });

  it('[MCP-01.6] quem autorizou rebaixado a MEMBER → conexão revogada; OWNER → ADMIN mantém', async () => {
    const { access } = await connect(admin);
    const second = await connect(owner);
    const otherOwner = await newPerson(ids.agencyA, 'OWNER');
    expect(
      (await asUser(otherOwner, http().patch(`/api/v1/users/${owner.id}`)).send({ agencyRole: 'ADMIN' }))
        .status,
    ).toBe(200);
    expect(await tokens.verify(second.access)).not.toBeNull();

    const res = await asUser(otherOwner, http().patch(`/api/v1/users/${admin.id}`)).send({
      agencyRole: 'MEMBER',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await tokens.verify(access)).toBeNull();
    const authorization = await db.mcpAuthorization.findFirstOrThrow({ where: { userId: admin.id } });
    expect(authorization.revokedAt).not.toBeNull();
  });

  it('[MCP-01.6] mudança feita fora da api (direto no banco) também barra o token', async () => {
    const { access, clientId, refresh: token } = await connect(admin);
    await db.user.update({ where: { id: admin.id }, data: { agencyRole: 'MEMBER' } });
    expect(await tokens.verify(access)).toBeNull();
    // A renovação confere de novo e derruba a conexão.
    expectOAuthError(await refresh(clientId, token), 'invalid_grant');
    expect(
      (await db.mcpAuthorization.findFirstOrThrow({ where: { userId: admin.id } })).revokedAt,
    ).not.toBeNull();
  });
});

describe('[MCP-01.7] conexões da agência', () => {
  it('[MCP-01.7] lista as ativas; revogar uma não derruba a outra do mesmo cliente', async () => {
    const clientId = await registered();
    const pairs = [];
    for (const person of [owner, admin]) {
      const { code, verifier } = await codeFor(person, clientId);
      const res = await exchange(clientId, code, verifier);
      pairs.push(res.body.access_token as string);
    }
    const list = await asUser(admin, http().get('/api/v1/mcp-authorizations'));
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(2);
    expect(list.body.items[0]).toEqual({
      id: expect.any(String),
      clientName: 'Claude',
      authorizedBy: { id: admin.id, name: 'Pessoa ADMIN' },
      createdAt: expect.any(String),
      lastUsedAt: null,
    });

    const target = (list.body.items as Array<{ id: string; authorizedBy: { id: string } }>).find(
      (i) => i.authorizedBy.id === owner.id,
    )!;
    const del = await asUser(admin, http().delete(`/api/v1/mcp-authorizations/${target.id}`));
    expect(del.status).toBe(204);
    expect(await tokens.verify(pairs[0]!)).toBeNull();
    expect(await tokens.verify(pairs[1]!)).not.toBeNull();
    const after = await asUser(owner, http().get('/api/v1/mcp-authorizations'));
    expect(after.body.items.map((i: { id: string }) => i.id)).not.toContain(target.id);
    expect((await asUser(admin, http().delete(`/api/v1/mcp-authorizations/${target.id}`))).status).toBe(404);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'mcp.revoked', entityId: target.id },
    });
    expect(audit).toMatchObject({ userId: admin.id, data: { reason: 'revoked_by_user' } });
  });

  it('[MCP-01.7] MEMBER não lista nem revoga', async () => {
    const { access } = await connect();
    const authorization = await db.mcpAuthorization.findFirstOrThrow({ where: { userId: owner.id } });
    expect((await asUser(member, http().get('/api/v1/mcp-authorizations'))).status).toBe(403);
    expect(
      (await asUser(member, http().delete(`/api/v1/mcp-authorizations/${authorization.id}`))).status,
    ).toBe(403);
    expect(await tokens.verify(access)).not.toBeNull();
  });

  it('[MCP-05.4] a agência B não vê nem revoga a conexão da A', async () => {
    const { access } = await connect();
    const authorization = await db.mcpAuthorization.findFirstOrThrow({ where: { userId: owner.id } });
    const list = await asUser(ownerB, http().get('/api/v1/mcp-authorizations'));
    expect(list.body.items).toEqual([]);
    const del = await asUser(ownerB, http().delete(`/api/v1/mcp-authorizations/${authorization.id}`));
    expect(del.status).toBe(404);
    expect(del.body.error.code).toBe('MCP_AUTHORIZATION_NOT_FOUND');
    expect(await tokens.verify(access)).not.toBeNull();
  });
});

describe('[MCP-05.3] limites', () => {
  const expectLimited = (res: request.Response) => {
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  };

  it('[MCP-05.3] mcp_register: 10 por hora por IP', async () => {
    for (let i = 0; i < RATE_LIMITS.mcp_register.limit; i++) expect((await register()).status).toBe(201);
    expectLimited(await register());
  });

  it('[MCP-05.3] mcp_authorize: 30 por minuto por IP', async () => {
    const query = { client_id: 'mcpc_x', redirect_uri: CLAUDE_CALLBACK };
    for (let i = 0; i < RATE_LIMITS.mcp_authorize.limit; i++)
      expect((await authorize(query)).status).toBe(400);
    expectLimited(await authorize(query));
  });

  it('[MCP-05.3] mcp_token: 30 por minuto por IP, somando token e revoke', async () => {
    const body = { grant_type: 'refresh_token', client_id: 'mcpc_x', refresh_token: 'r' };
    for (let i = 0; i < RATE_LIMITS.mcp_token.limit - 1; i++)
      expect((await tokenCall(body)).status).toBe(401);
    const revoke = await http()
      .post('/api/mcp-oauth/revoke')
      .set('X-Forwarded-For', ip)
      .type('form')
      .send({ token: 'x' });
    expect(revoke.status).toBe(200);
    expectLimited(await tokenCall(body));
  });
});

describe('[MCP-05.5] logs', () => {
  it('[MCP-05.5] o fluxo inteiro não loga token, código, verificador nem e-mail', async () => {
    const spies = (['log', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(Logger.prototype, level),
    );
    const clientId = await registered();
    const { code, verifier } = await codeFor(owner, clientId);
    const res = await exchange(clientId, code, verifier);
    await refresh(clientId, res.body.refresh_token as string);
    await refresh(clientId, res.body.refresh_token as string);
    const logged = JSON.stringify(spies.map((spy) => spy.mock.calls));
    for (const secret of [code, verifier, res.body.access_token, res.body.refresh_token, '@teste.local']) {
      expect(logged).not.toContain(secret);
    }
  });
});

describe('[MCP-01.6] limpeza diária', () => {
  it('[MCP-01.6] apaga códigos vencidos, tokens vencidos há mais de 1 dia e clientes órfãos de 7 dias', async () => {
    const { clientId: busyClientId } = await connect();
    const authorization = await db.mcpAuthorization.findFirstOrThrow({ where: { userId: owner.id } });
    const old = new Date(Date.now() - 8 * 86_400_000);
    const busy = await db.mcpClient.update({
      where: { clientId: busyClientId },
      data: { createdAt: old, lastUsedAt: old },
    });
    const orphan = await db.mcpClient.create({
      data: {
        clientId: `mcpc_${randomUUID()}`,
        clientName: 'Órfão',
        redirectUris: [CLAUDE_CALLBACK],
        tokenEndpointAuthMethod: 'none',
        createdAt: old,
      },
    });
    const young = await db.mcpClient.create({
      data: {
        clientId: `mcpc_${randomUUID()}`,
        clientName: 'Novo',
        redirectUris: [CLAUDE_CALLBACK],
        tokenEndpointAuthMethod: 'none',
      },
    });
    const base = { authorizationId: authorization.id, agencyId: ids.agencyA };
    await db.mcpAuthCode.create({
      data: {
        ...base,
        codeHash: `velho-${randomUUID()}`,
        codeChallenge: pkce().challenge,
        redirectUri: CLAUDE_CALLBACK,
        resource: RESOURCE,
        createdAt: new Date(Date.now() - 3_600_000),
        expiresAt: new Date(Date.now() - 1_000),
      },
    });
    const twoDays = new Date(Date.now() - 2 * 86_400_000);
    const halfDay = new Date(Date.now() - 12 * 3_600_000);
    await db.mcpToken.createMany({
      data: [
        {
          ...base,
          tokenHash: `t1-${randomUUID()}`,
          kind: 'ACCESS',
          familyId: randomUUID(),
          createdAt: new Date(twoDays.getTime() - 1_000),
          expiresAt: twoDays,
        },
        {
          ...base,
          tokenHash: `t2-${randomUUID()}`,
          kind: 'ACCESS',
          familyId: randomUUID(),
          createdAt: new Date(halfDay.getTime() - 1_000),
          expiresAt: halfDay,
        },
      ],
    });
    const tokensBefore = await db.mcpToken.count({ where: base });

    const result = await new McpCleanupService(app.get(AppPrismaService)).purge();
    expect(result.codes).toBeGreaterThanOrEqual(1);
    expect(result.tokens).toBeGreaterThanOrEqual(1);
    expect(await db.mcpToken.count({ where: base })).toBe(tokensBefore - 1);
    expect(await db.mcpAuthCode.count({ where: { ...base, expiresAt: { lt: new Date() } } })).toBe(0);
    expect(await db.mcpClient.findUnique({ where: { id: orphan.id } })).toBeNull();
    expect(await db.mcpClient.findUnique({ where: { id: busy.id } })).not.toBeNull();
    expect(await db.mcpClient.findUnique({ where: { id: young.id } })).not.toBeNull();
  });
});
