/**
 * Conector MCP (spec 14, tarefa 4): `POST /api/mcp` com o cliente do SDK, Postgres, RLS, Redis e
 * storage reais. Os tokens do conector são gravados direto no banco (o OAuth é a tarefa 3).
 */
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  addDays,
  type ApprovalMode,
  fromZonedParts,
  localDate,
  MCP_ERROR_MESSAGES,
  MCP_MEDIA,
  MCP_TOKEN_PREFIX,
  MCP_TOOL_NAMES,
  RATE_LIMITS,
} from '@crmsociais/shared';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { type INestApplication, Logger } from '@nestjs/common';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { PrismaClient, SocialPlatform } from '../../src/generated/prisma/client';
import type { SafeFetchDeps, SafeFetchRequest } from '../../src/integrations/fetch/safe-fetch';
import { StorageAdapter } from '../../src/integrations/storage/storage.adapter';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { MCP_SAFE_FETCH_DEPS } from '../../src/modules/mcp/mcp-media.service';
import { McpMediaSlots } from '../../src/modules/mcp/mcp-media-slots';
import { mcpTokenHash, newMcpToken } from '../../src/modules/mcp-auth/mcp-secrets';
import { superClient } from '../db';
import { createTestApi, TEST_APP_URL, testEnv } from '../test-api';

const TZ = 'America/Sao_Paulo';
const HASH_SECRET = testEnv().HASH_SECRET!;
const BLOCKED_PUBLIC_IP = '93.184.216.40';
const PUBLIC_IP = '93.184.216.34';
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);

let app: INestApplication;
let baseUrl: string;
let redis: Redis;
let db: PrismaClient;
let media: http.Server;
let mediaPort: number;
/** Downloads lentos presos no servidor de mídia até `releaseSlow()`. */
let slowPending: { res: http.ServerResponse; ok: boolean }[] = [];

function releaseSlow() {
  for (const { res, ok } of slowPending) {
    if (ok) {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': PNG.length });
      res.end(PNG);
    } else {
      res.writeHead(404);
      res.end();
    }
  }
  slowPending = [];
}

interface World {
  agencyA: string;
  agencyB: string;
  owner: string;
  locA1: string;
  locA2: string;
  locArchived: string;
  locB1: string;
  fbA1: string;
  igA1: string;
  reauthA1: string;
  fbA2: string;
  fbB1: string;
  token: string;
  authorizationId: string;
}
let w: World;

// ---------------------------------------------------------------------------------------------
// Montagem

async function account(
  locationId: string,
  platform: SocialPlatform,
  status: 'ACTIVE' | 'NEEDS_REAUTH' = 'ACTIVE',
) {
  const type = platform === 'FACEBOOK' ? 'FACEBOOK_PAGE' : 'INSTAGRAM_BUSINESS';
  const created = await db.socialAccount.create({
    data: {
      locationId,
      platform,
      authProvider: platform === 'FACEBOOK' ? 'META_FACEBOOK' : 'META_INSTAGRAM',
      type,
      externalId: randomUUID(),
      name: `${platform} ${randomUUID().slice(0, 4)}`,
      username: platform === 'INSTAGRAM' ? 'clinica' : null,
      status,
      statusReason: status === 'NEEDS_REAUTH' ? 'TOKEN_EXPIRED' : null,
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return created.id;
}

/** Autorização do conector com um token de acesso válido, gravados direto no banco. */
async function grant(agencyId: string, userId: string, expiresInMs = 3_600_000) {
  const client = await db.mcpClient.create({
    data: {
      clientId: randomUUID(),
      clientName: 'Claude',
      redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
      tokenEndpointAuthMethod: 'none',
    },
  });
  const authorization = await db.mcpAuthorization.create({ data: { agencyId, userId, clientId: client.id } });
  const token = newMcpToken('ACCESS');
  await db.mcpToken.create({
    data: {
      tokenHash: mcpTokenHash(token, HASH_SECRET),
      authorizationId: authorization.id,
      agencyId,
      kind: 'ACCESS',
      familyId: randomUUID(),
      createdAt: new Date(Math.min(Date.now(), Date.now() + expiresInMs) - 60_000),
      expiresAt: new Date(Date.now() + expiresInMs),
    },
  });
  return { token, authorizationId: authorization.id };
}

async function seedWorld(): Promise<World> {
  const suffix = randomUUID().slice(0, 8);
  const agencyA = (await db.agency.create({ data: { name: `Agência MCP ${suffix}` } })).id;
  const agencyB = (await db.agency.create({ data: { name: `Outra ${suffix}` } })).id;
  const owner = (
    await db.user.create({
      data: { agencyId: agencyA, name: 'Dona', email: `dona-${suffix}@teste.local`, agencyRole: 'OWNER' },
    })
  ).id;
  await db.user.create({
    data: { agencyId: agencyB, name: 'Outro', email: `outro-${suffix}@teste.local`, agencyRole: 'OWNER' },
  });
  const loc = async (agencyId: string, name: string, status: 'ACTIVE' | 'ARCHIVED' = 'ACTIVE') =>
    (await db.location.create({ data: { agencyId, name: `${name} ${suffix}`, status } })).id;
  const locA1 = await loc(agencyA, 'Clínica A1');
  const locA2 = await loc(agencyA, 'Clínica A2');
  const locArchived = await loc(agencyA, 'Clínica arquivada', 'ARCHIVED');
  const locB1 = await loc(agencyB, 'Clínica B1');
  const ids = {
    agencyA,
    agencyB,
    owner,
    locA1,
    locA2,
    locArchived,
    locB1,
    fbA1: await account(locA1, 'FACEBOOK'),
    igA1: await account(locA1, 'INSTAGRAM'),
    reauthA1: await account(locA1, 'FACEBOOK', 'NEEDS_REAUTH'),
    fbA2: await account(locA2, 'FACEBOOK'),
    fbB1: await account(locB1, 'FACEBOOK'),
  };
  return { ...ids, ...(await grant(agencyA, owner)) };
}

/** `HH:MM` local de daqui a `minutes` minutos (e o dia). */
function localIn(minutes: number): { data: string; hora: string } {
  const at = new Date(Date.now() + minutes * 60_000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string) => parts.find((part) => part.type === type)!.value;
  return { data: `${get('year')}-${get('month')}-${get('day')}`, hora: `${get('hour')}:${get('minute')}` };
}

const dayAhead = (days: number) => addDays(localDate(new Date(), TZ), days);

// ---------------------------------------------------------------------------------------------
// Clientes

const rpcCall = (name: string, args: unknown, id: number | string = 1) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name, arguments: args },
});

/** Pedido JSON-RPC cru (para os casos de HTTP: 401, 405, 429). */
function rpc(token: string | undefined, body: unknown, path = '/api/mcp') {
  const req = request(app.getHttpServer())
    .post(path)
    .set('Accept', 'application/json, text/event-stream')
    .set('Content-Type', 'application/json');
  if (token) void req.set('Authorization', `Bearer ${token}`);
  return req.send(JSON.stringify(body));
}

interface ToolResult {
  isError?: boolean;
  content: { type: string; text: string }[];
}

/** O cliente MCP do SDK, como o Claude Code usa. */
async function connect(token = w.token): Promise<Client> {
  const client = new Client({ name: 'teste-crmsociais', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/api/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

let mcp: Client;

async function tool<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}) {
  const result = (await mcp.callTool({ name, arguments: args })) as ToolResult;
  const body = JSON.parse(result.content[0]!.text) as T;
  return { ok: !result.isError, body };
}

async function toolOk<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}) {
  const res = await tool<T>(name, args);
  expect(res.ok, JSON.stringify(res.body)).toBe(true);
  return res.body;
}

interface ToolError {
  codigo: string;
  mensagem: string;
  campo?: string;
  indice?: number;
}

async function toolError(name: string, args: Record<string, unknown> = {}) {
  const res = await tool<ToolError>(name, args);
  expect(res.ok, JSON.stringify(res.body)).toBe(false);
  return res.body;
}

const fbPost = (extra: Record<string, unknown> = {}) => ({
  subconta_id: w.locA1,
  contas: [{ conta_id: w.fbA1, formato: 'TEXT' }],
  legenda: 'Dica de saúde: beba água',
  ...extra,
});

// ---------------------------------------------------------------------------------------------
// Servidor de mídia local (nunca a internet)

function startMediaServer(): Promise<void> {
  media = http.createServer((req, res) => {
    if (req.url === '/foto.png') {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': PNG.length });
      res.end(PNG);
    } else if (req.url === '/texto.jpg') {
      res.writeHead(200, { 'content-type': 'image/jpeg' });
      res.end('isto não é uma imagem');
    } else if (req.url === '/enorme.mp4') {
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(200 * 1024 * 1024) });
      res.write(Buffer.alloc(1024));
    } else if (req.url === '/lento.png' || req.url === '/lento-falha.png') {
      slowPending.push({ res, ok: req.url === '/lento.png' });
    } else if (req.url === '/para-dentro') {
      res.writeHead(302, { location: 'https://interno.exemplo.com/foto.png' });
      res.end();
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  return new Promise((resolve) =>
    media.listen(0, '127.0.0.1', () => {
      mediaPort = (media.address() as AddressInfo).port;
      resolve();
    }),
  );
}

/** Resolve os nomes de teste e manda a conexão ao servidor local (a URL continua `https`). */
function useLocalMedia() {
  const table: Record<string, string> = {
    'midia.exemplo.com': PUBLIC_IP,
    'interno.exemplo.com': '10.0.0.5',
    'vps.exemplo.com': BLOCKED_PUBLIC_IP,
  };
  const localRequest: SafeFetchRequest = ({ url, signal }) =>
    new Promise((resolve, reject) => {
      const req = http.get(
        { host: '127.0.0.1', port: mediaPort, path: `${url.pathname}${url.search}`, signal },
        (res) =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: res,
            destroy: () => res.destroy(),
          }),
      );
      req.on('error', reject);
    });
  const deps: SafeFetchDeps = {
    lookup: (host) => Promise.resolve(table[host] ? [{ address: table[host], family: 4 as const }] : []),
    request: localRequest,
  };
  Object.assign(app.get<SafeFetchDeps>(MCP_SAFE_FETCH_DEPS), deps);
}

// ---------------------------------------------------------------------------------------------

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  await redis.flushdb();
  app = await createTestApi({ MCP_BLOCKED_ADDRESSES: BLOCKED_PUBLIC_IP });
  await whenRedisReady(app.get(REDIS));
  await app.listen(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  await startMediaServer();
  useLocalMedia();
});

beforeEach(async () => {
  await redis.flushdb();
  w = await seedWorld();
  mcp = await connect();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await mcp.close();
});

afterAll(async () => {
  await app.close();
  media.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

// ---------------------------------------------------------------------------------------------

describe('acesso ao conector (MCP-01.1, MCP-01.6)', () => {
  const challenge = `Bearer resource_metadata="${TEST_APP_URL}/.well-known/oauth-protected-resource/api/mcp"`;

  it('[MCP-01.1] sem token: 401 com WWW-Authenticate apontando os metadados do recurso', async () => {
    const res = await rpc(undefined, rpcCall('listar_subcontas', {}));
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toBe(challenge);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('[MCP-01.1][MCP-01.6] token inválido, vencido, de renovação, revogado, de quem virou MEMBER ou de usuário inativo → 401', async () => {
    const expired = await grant(w.agencyA, w.owner, -1000);
    const revoked = await grant(w.agencyA, w.owner);
    await db.mcpAuthorization.update({
      where: { id: revoked.authorizationId },
      data: { revokedAt: new Date() },
    });
    const refresh = newMcpToken('REFRESH');
    await db.mcpToken.create({
      data: {
        tokenHash: mcpTokenHash(refresh, HASH_SECRET),
        authorizationId: w.authorizationId,
        agencyId: w.agencyA,
        kind: 'REFRESH',
        familyId: randomUUID(),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    const admin = await db.user.create({
      data: {
        agencyId: w.agencyA,
        name: 'Ex-admin',
        email: `ex-${randomUUID()}@teste.local`,
        agencyRole: 'ADMIN',
      },
    });
    const demoted = await grant(w.agencyA, admin.id);
    await db.user.update({ where: { id: admin.id }, data: { agencyRole: 'MEMBER' } });
    const other = await db.user.create({
      data: {
        agencyId: w.agencyA,
        name: 'Inativa',
        email: `in-${randomUUID()}@teste.local`,
        agencyRole: 'ADMIN',
      },
    });
    const inactive = await grant(w.agencyA, other.id);
    await db.user.update({ where: { id: other.id }, data: { active: false } });

    for (const token of [
      `${MCP_TOKEN_PREFIX.ACCESS}nao-existe`,
      expired.token,
      revoked.token,
      refresh,
      demoted.token,
      inactive.token,
    ]) {
      const res = await rpc(token, rpcCall('listar_subcontas', {}));
      expect(res.status, token.slice(0, 12)).toBe(401);
      expect(res.headers['www-authenticate']).toBe(`${challenge}, error="invalid_token"`);
    }
    // O JWT da tela não abre o conector.
    const res = await rpc('eyJhbGciOiJIUzI1NiJ9.e30.x', rpcCall('listar_subcontas', {}));
    expect(res.status).toBe(401);
  });

  it('[MCP-05.3] GET e DELETE em /api/mcp → 405 (modo sem estado)', async () => {
    for (const method of ['get', 'delete'] as const) {
      const agent = request(app.getHttpServer());
      const res = await agent[method]('/api/mcp').set('Authorization', `Bearer ${w.token}`);
      expect(res.status).toBe(405);
      expect(res.headers.allow).toBe('POST');
    }
  });

  it('[MCP-01.6] o uso grava last_used_at na autorização', async () => {
    await toolOk('listar_subcontas');
    const row = await db.mcpAuthorization.findUniqueOrThrow({ where: { id: w.authorizationId } });
    expect(row.lastUsedAt).not.toBeNull();
  });
});

describe('ferramentas registradas (seção 3.4, MCP-03.3, MCP-05.2)', () => {
  it('[MCP-05.2][MCP-03.3] as doze ferramentas, em português, e nenhuma para aprovar ou publicar na hora', async () => {
    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...MCP_TOOL_NAMES].sort());
    for (const t of tools) {
      expect(t.description).toMatch(/[ãçéêíóú]|sub-conta/);
      expect(t.inputSchema.type).toBe('object');
    }
    expect(tools.find((t) => t.name === 'listar_contas')!.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === 'apagar_post')!.annotations?.destructiveHint).toBe(true);
    const criar = tools.find((t) => t.name === 'criar_post')!.inputSchema as {
      properties: Record<string, { enum?: string[] }>;
      additionalProperties?: boolean;
    };
    expect(criar.properties.modo?.enum).toEqual(['rascunho', 'agendar']);
    expect(criar.additionalProperties).toBe(false);
    const lote = tools.find((t) => t.name === 'criar_posts_em_lote')!.inputSchema as unknown as {
      properties: { posts: { items: { properties: Record<string, unknown> }; maxItems: number } };
    };
    expect(lote.properties.posts.maxItems).toBe(31);
    expect(lote.properties.posts.items.properties).toHaveProperty('contas');

    // Nada de "publicar agora": modo desconhecido ou campo a mais são recusados.
    expect((await toolError('criar_post', fbPost({ modo: 'agora' }))).codigo).toBe('VALIDATION_ERROR');
    expect((await toolError('criar_post', fbPost({ publicar_agora: true }))).codigo).toBe('VALIDATION_ERROR');
    expect((await toolError('aprovar_post', { subconta_id: w.locA1 })).codigo).toBe('VALIDATION_ERROR');
    expect(await db.post.count({ where: { locationId: w.locA1 } })).toBe(0);
  });

  it('[MCP-03.5] argumentos inválidos voltam como erro de ferramenta com o campo', async () => {
    const err = await toolError('listar_contas', { subconta_id: 'nao-e-uuid' });
    expect(err).toMatchObject({ codigo: 'VALIDATION_ERROR', campo: 'subconta_id' });
    const extra = await toolError('listar_contas', { subconta_id: w.locA1, outro: 1 });
    expect(extra.codigo).toBe('VALIDATION_ERROR');
  });

  it('[MCP-05.3] query na URL do conector é recusada', async () => {
    const res = await rpc(w.token, rpcCall('listar_subcontas', {}), '/api/mcp?extra=1');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('leitura (MCP-02)', () => {
  it('[MCP-02.1] listar_subcontas: ativas da agência, com fuso, aprovação e redes conectadas', async () => {
    await db.location.update({ where: { id: w.locA2 }, data: { approvalMode: 'INTERNAL' } });
    const body = await toolOk<{
      subcontas: { id: string; fuso: string; modo_aprovacao: string; redes_conectadas: string[] }[];
    }>('listar_subcontas');
    expect(body.subcontas.map((s) => s.id).sort()).toEqual([w.locA1, w.locA2].sort());
    const a1 = body.subcontas.find((s) => s.id === w.locA1)!;
    expect(a1).toMatchObject({
      fuso: TZ,
      modo_aprovacao: 'NONE',
      redes_conectadas: ['INSTAGRAM', 'FACEBOOK'],
    });
    expect(body.subcontas.find((s) => s.id === w.locA2)!.modo_aprovacao).toBe('INTERNAL');
  });

  it('[MCP-02.2] listar_contas: marca quem não pode receber posts', async () => {
    const { contas } = await toolOk<{ contas: { id: string; pode_receber_posts: boolean; rede: string }[] }>(
      'listar_contas',
      { subconta_id: w.locA1 },
    );
    expect(contas.map((c) => c.id).sort()).toEqual([w.fbA1, w.igA1, w.reauthA1].sort());
    expect(contas.find((c) => c.id === w.reauthA1)!.pode_receber_posts).toBe(false);
    expect(contas.find((c) => c.id === w.fbA1)!.pode_receber_posts).toBe(true);
  });

  it('[MCP-02.3] listar_midia: só prontos, com busca e paginação', async () => {
    const asset = (fileName: string, status: 'READY' | 'PENDING', locationId = w.locA1) =>
      db.asset.create({
        data: {
          locationId,
          createdBy: w.owner,
          kind: 'IMAGE',
          fileName,
          storageKey: `locations/${locationId}/assets/${randomUUID()}`,
          mime: 'image/jpeg',
          sizeBytes: 1000n,
          status,
          width: 1080,
          height: 1080,
        },
      });
    await asset('campanha-maio.jpg', 'READY');
    await asset('campanha-pendente.jpg', 'PENDING');
    await asset('outro.jpg', 'READY');
    await asset('campanha-a2.jpg', 'READY', w.locA2);
    const all = await toolOk<{
      midias: { nome: string; largura: number }[];
      total: number;
      tem_mais: boolean;
    }>('listar_midia', { subconta_id: w.locA1 });
    expect(all.total).toBe(2);
    expect(all.tem_mais).toBe(false);
    const found = await toolOk<{ midias: { nome: string; largura: number }[] }>('listar_midia', {
      subconta_id: w.locA1,
      busca: 'campanha',
    });
    expect(found.midias).toEqual([
      expect.objectContaining({ nome: 'campanha-maio.jpg', largura: 1080, tipo: 'IMAGEM' }),
    ]);
  });

  it('[MCP-02.4] listar_categorias_e_tags: categorias ativas e tags', async () => {
    await db.postCategory.create({
      data: { locationId: w.locA1, name: 'Dicas', nameKey: 'dicas', color: 'GREEN', createdBy: w.owner },
    });
    await db.postCategory.create({
      data: {
        locationId: w.locA1,
        name: 'Velha',
        nameKey: 'velha',
        color: 'RED',
        createdBy: w.owner,
        archivedAt: new Date(),
      },
    });
    await db.postTag.create({ data: { locationId: w.locA1, name: 'verão', nameKey: 'verao' } });
    const body = await toolOk<{ categorias: { nome: string; cor: string }[]; tags: { nome: string }[] }>(
      'listar_categorias_e_tags',
      { subconta_id: w.locA1 },
    );
    expect(body.categorias).toEqual([expect.objectContaining({ nome: 'Dicas', cor: 'GREEN' })]);
    expect(body.tags.map((t) => t.nome)).toEqual(['verão']);
  });

  it('[MCP-02.5] ver_calendario: até 62 dias (duas consultas), no fuso, sem modelos nem apagados', async () => {
    const at = (days: number) => {
      const [year, month, day] = dayAhead(days).split('-').map(Number) as [number, number, number];
      return fromZonedParts({ year, month, day, hour: 9, minute: 30 }, TZ);
    };
    const draft = async (days: number, data: Record<string, unknown> = {}) => {
      const post = await db.post.create({
        data: {
          locationId: w.locA1,
          caption: `Post do dia ${days}`,
          createdBy: w.owner,
          plannedAt: at(days),
          ...data,
        },
      });
      await db.postTarget.create({
        data: {
          postId: post.id,
          locationId: w.locA1,
          accountId: w.fbA1,
          platform: 'FACEBOOK',
          format: 'TEXT',
        },
      });
      return post.id;
    };
    const early = await draft(2);
    const late = await draft(55);
    await draft(10, { deletedAt: new Date() });
    await draft(11, { isSeriesTemplate: true });
    await draft(70);

    const body = await toolOk<{
      fuso: string;
      truncado: boolean;
      posts: {
        id: string;
        data: string;
        hora: string;
        versao: number;
        redes: string[];
        link: string;
        agendado: boolean;
      }[];
    }>('ver_calendario', { subconta_id: w.locA1, de: dayAhead(0), ate: dayAhead(61) });
    expect(body.posts.map((p) => p.id)).toEqual([early, late]);
    expect(body.posts[0]).toMatchObject({
      data: dayAhead(2),
      hora: '09:30',
      versao: 1,
      redes: ['FACEBOOK'],
      agendado: false,
      link: `${TEST_APP_URL}/l/${w.locA1}/posts/${early}`,
    });
    const tooLong = await toolError('ver_calendario', {
      subconta_id: w.locA1,
      de: dayAhead(0),
      ate: dayAhead(62),
    });
    expect(tooLong).toMatchObject({ codigo: 'VALIDATION_ERROR', campo: 'ate' });
  });

  it('[MCP-02.6] melhores_horarios: mesmo cálculo do modal (padrão sem histórico)', async () => {
    const body = await toolOk<{
      horarios: { data: string; hora: string; instante: string }[];
      base: { fonte: string }[];
    }>('melhores_horarios', { subconta_id: w.locA1, contas: [w.fbA1] });
    expect(body.horarios.length).toBeGreaterThan(0);
    expect(body.horarios[0]!.hora).toMatch(/^\d{2}:00$/);
    expect(body.base).toEqual([{ conta_id: w.fbA1, fonte: 'PADRAO', posts: 0 }]);
  });

  it('[MCP-02.7] regras_das_redes: só as redes conectadas, lidas do shared', async () => {
    const body = await toolOk<{ redes: { rede: string; formatos: { formato: string }[] }[] }>(
      'regras_das_redes',
      {
        subconta_id: w.locA2,
      },
    );
    expect(body.redes.map((r) => r.rede)).toEqual(['FACEBOOK']);
    expect(body.redes[0]!.formatos.map((f) => f.formato)).toContain('TEXT');
  });
});

describe('sub-conta e isolamento (MCP-05.1, MCP-05.4)', () => {
  it('[MCP-05.1] sub-conta de outra agência, arquivada ou inexistente → o mesmo "sub-conta não encontrada"', async () => {
    const cases: [string, Record<string, unknown>][] = [
      ['listar_contas', {}],
      ['listar_midia', {}],
      ['listar_categorias_e_tags', {}],
      ['ver_calendario', { de: dayAhead(0), ate: dayAhead(5) }],
      ['regras_das_redes', {}],
      ['criar_post', { contas: [{ conta_id: w.fbB1, formato: 'TEXT' }], legenda: 'x' }],
      ['enviar_midia', { nome: 'a.png', conteudo_base64: PNG.toString('base64') }],
      ['apagar_post', { post_id: randomUUID() }],
    ];
    const messages = new Set<string>();
    for (const locationId of [w.locB1, w.locArchived, randomUUID()]) {
      for (const [name, args] of cases) {
        const err = await toolError(name, { subconta_id: locationId, ...args });
        expect(err.codigo, `${name} ${locationId}`).toBe('LOCATION_NOT_FOUND');
        expect(err.campo).toBe('subconta_id');
        messages.add(err.mensagem);
      }
    }
    expect(messages.size).toBe(1);
    expect(await db.post.count({ where: { locationId: { in: [w.locB1, w.locArchived] } } })).toBe(0);
    expect(await db.asset.count({ where: { locationId: { in: [w.locB1, w.locArchived] } } })).toBe(0);
  });

  it('[MCP-05.4] conta, mídia, categoria e post de outra sub-conta não existem aqui', async () => {
    const assetA2 = await db.asset.create({
      data: {
        locationId: w.locA2,
        createdBy: w.owner,
        kind: 'IMAGE',
        fileName: 'a2.jpg',
        storageKey: `locations/${w.locA2}/assets/${randomUUID()}`,
        mime: 'image/jpeg',
        sizeBytes: 10n,
        status: 'READY',
      },
    });
    const categoryA2 = await db.postCategory.create({
      data: { locationId: w.locA2, name: 'A2', nameKey: 'a2', color: 'BLUE', createdBy: w.owner },
    });
    const postA2 = await db.post.create({
      data: { locationId: w.locA2, caption: 'da A2', createdBy: w.owner },
    });
    await db.postTarget.create({
      data: {
        postId: postA2.id,
        locationId: w.locA2,
        accountId: w.fbA2,
        platform: 'FACEBOOK',
        format: 'TEXT',
      },
    });

    expect(
      (await toolError('criar_post', fbPost({ contas: [{ conta_id: w.fbA2, formato: 'TEXT' }] }))).codigo,
    ).toBe('SOCIAL_ACCOUNT_NOT_FOUND');
    expect((await toolError('criar_post', fbPost({ midia_ids: [assetA2.id] }))).codigo).toBe(
      'ASSET_NOT_FOUND',
    );
    expect((await toolError('criar_post', fbPost({ categoria_id: categoryA2.id }))).codigo).toBe(
      'CATEGORY_NOT_FOUND',
    );
    expect((await toolError('melhores_horarios', { subconta_id: w.locA1, contas: [w.fbA2] })).codigo).toBe(
      'SOCIAL_ACCOUNT_NOT_FOUND',
    );
    const edit = await toolError('editar_post', {
      subconta_id: w.locA1,
      post_id: postA2.id,
      versao: 1,
      legenda: 'invadido',
    });
    expect(edit).toMatchObject({ codigo: 'POST_NOT_FOUND', campo: 'post_id' });
    expect((await toolError('apagar_post', { subconta_id: w.locA1, post_id: postA2.id })).codigo).toBe(
      'POST_NOT_FOUND',
    );
    const after = await db.post.findUniqueOrThrow({ where: { id: postA2.id } });
    expect(after).toMatchObject({ caption: 'da A2', deletedAt: null });
    expect(await db.post.count({ where: { locationId: w.locA1 } })).toBe(0);
  });
});

describe('criar posts (MCP-03.1–03.5, MCP-03.8)', () => {
  it('[MCP-03.1][MCP-03.2][MCP-03.8] rascunho com dia planejado, categoria e tags novas; auditoria "via Claude"', async () => {
    const category = await db.postCategory.create({
      data: { locationId: w.locA1, name: 'Dicas', nameKey: 'dicas', color: 'GREEN', createdBy: w.owner },
    });
    const body = await toolOk<{
      post_id: string;
      status: string;
      data: string;
      hora: string;
      versao: number;
      link: string;
    }>(
      'criar_post',
      fbPost({
        primeiro_comentario: 'Agende sua consulta',
        categoria_id: category.id,
        tags: ['Verão', 'hidratação'],
        data: dayAhead(3),
        hora: '10:15',
      }),
    );
    expect(body).toMatchObject({ status: 'DRAFT', data: dayAhead(3), hora: '10:15', versao: 1 });
    expect(body.link).toBe(`${TEST_APP_URL}/l/${w.locA1}/posts/${body.post_id}`);
    const post = await db.post.findUniqueOrThrow({
      where: { id: body.post_id },
      include: { targets: true, tagLinks: { include: { tag: true } } },
    });
    expect(post).toMatchObject({
      caption: 'Dica de saúde: beba água',
      firstComment: 'Agende sua consulta',
      categoryId: category.id,
    });
    expect(post.scheduledAt).toBeNull();
    expect(post.plannedAt).not.toBeNull();
    expect(post.tagLinks.map((l) => l.tag.name).sort()).toEqual(['Verão', 'hidratação']);
    expect(post.targets).toEqual([
      expect.objectContaining({ accountId: w.fbA1, format: 'TEXT', status: 'DRAFT' }),
    ]);

    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'post.created', entityId: body.post_id },
    });
    expect(audit.userId).toBe(w.owner);
    expect(audit.data).toMatchObject({ via: 'mcp', mcpAuthorizationId: w.authorizationId });
    expect(JSON.stringify(audit.data)).not.toContain('beba água');
    const tagAudits = await db.auditLog.findMany({ where: { action: 'tag.created', locationId: w.locA1 } });
    expect(tagAudits).toHaveLength(2);
    for (const entry of tagAudits) expect(entry.data).toMatchObject({ via: 'mcp' });

    // Aparece no calendário como os outros (MCP-03.8).
    const calendar = await toolOk<{ posts: { id: string }[] }>('ver_calendario', {
      subconta_id: w.locA1,
      de: dayAhead(0),
      ate: dayAhead(10),
    });
    expect(calendar.posts.map((p) => p.id)).toEqual([body.post_id]);
  });

  it('[MCP-03.2] agendar a 15 min ou mais: SCHEDULED; a menos de 15 min: recusado sem criar nada', async () => {
    const soon = localIn(10);
    const tooSoon = await toolError('criar_post', fbPost({ modo: 'agendar', ...soon }));
    expect(tooSoon).toMatchObject({ codigo: 'MCP_SCHEDULE_TOO_SOON', campo: 'hora' });
    const noTime = await toolError('criar_post', fbPost({ modo: 'agendar' }));
    expect(noTime.codigo).toBe('VALIDATION_ERROR');
    expect(await db.post.count({ where: { locationId: w.locA1 } })).toBe(0);

    const later = localIn(30);
    const body = await toolOk<{
      post_id: string;
      status: string;
      data: string;
      hora: string;
      aprovacao: string;
    }>('criar_post', fbPost({ modo: 'agendar', ...later }));
    expect(body).toMatchObject({ status: 'SCHEDULED', ...later, aprovacao: 'NONE' });
    const target = await db.postTarget.findFirstOrThrow({ where: { postId: body.post_id } });
    expect(target.status).toBe('SCHEDULED');
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'post.scheduled', entityId: body.post_id },
    });
    expect(audit.data).toMatchObject({ via: 'mcp', mcpAuthorizationId: w.authorizationId });
  });

  it.each([
    ['NONE', 'NONE'],
    ['INTERNAL', 'PENDING_INTERNAL'],
    ['INTERNAL_AND_CLIENT', 'PENDING_INTERNAL'],
    ['CLIENT', 'NONE'],
  ] as [ApprovalMode, string][])(
    '[MCP-03.3] modo %s: agendado pelo conector fica %s, nunca aprovado',
    async (mode, expected) => {
      await db.location.update({ where: { id: w.locA1 }, data: { approvalMode: mode } });
      const body = await toolOk<{ post_id: string; aprovacao: string }>(
        'criar_post',
        fbPost({ modo: 'agendar', ...localIn(60) }),
      );
      expect(body.aprovacao).toBe(expected);
      const post = await db.post.findUniqueOrThrow({ where: { id: body.post_id } });
      expect(post.approvalStatus).toBe(expected);
      expect(post.approvedVersion).toBeNull();
      const events = await db.postApprovalEvent.findMany({ where: { postId: body.post_id } });
      expect(events.map((e) => e.action)).toEqual(expected === 'PENDING_INTERNAL' ? ['SUBMIT'] : []);
      expect(
        await db.auditLog.count({ where: { entityId: body.post_id, action: 'post.approval_approved' } }),
      ).toBe(0);
    },
  );

  it('[MCP-03.3] editar pelo conector um post aprovado (modo INTERNAL) volta a pedir aprovação', async () => {
    await db.location.update({ where: { id: w.locA1 }, data: { approvalMode: 'INTERNAL' } });
    const created = await toolOk<{ post_id: string }>(
      'criar_post',
      fbPost({ modo: 'agendar', ...localIn(90) }),
    );
    await db.post.update({
      where: { id: created.post_id },
      data: { approvalStatus: 'APPROVED', approvedVersion: 1 },
    });
    const edited = await toolOk<{ aprovacao: string; versao: number }>('editar_post', {
      subconta_id: w.locA1,
      post_id: created.post_id,
      versao: 1,
      legenda: 'Legenda nova',
    });
    expect(edited).toMatchObject({ aprovacao: 'PENDING_INTERNAL', versao: 2 });
  });

  it('[MCP-03.5] recusa da validação da rede: código estável, mensagem pt-BR e o campo', async () => {
    const err = await toolError('criar_post', fbPost({ legenda: '', modo: 'agendar', ...localIn(60) }));
    expect(err.codigo).toBe('POST_VALIDATION_FAILED');
    expect(err.campo).toBe('contas.0.legenda');
    expect(err.mensagem).toMatch(/^O post não cabe .*texto do post para o Facebook/);
    const inactive = await toolError(
      'criar_post',
      fbPost({ contas: [{ conta_id: w.reauthA1, formato: 'TEXT' }], modo: 'agendar', ...localIn(60) }),
    );
    expect(inactive).toMatchObject({ codigo: 'ACCOUNT_NOT_ACTIVE', campo: 'contas.0' });
    expect(await db.post.count({ where: { locationId: w.locA1 } })).toBe(0);
  });

  it('[MCP-03.4] lote: os válidos são criados e cada recusado volta com índice e motivo', async () => {
    const posts = [
      { contas: [{ conta_id: w.fbA1, formato: 'TEXT' }], legenda: 'um', data: dayAhead(2), hora: '09:00' },
      { contas: [{ conta_id: w.fbA1, formato: 'TEXT' }], legenda: 'dois', modo: 'agendar', ...localIn(5) },
      { contas: [{ conta_id: w.fbB1, formato: 'TEXT' }], legenda: 'três' },
      { contas: [], legenda: 'quatro' },
      { contas: [{ conta_id: w.fbA1, formato: 'TEXT' }], legenda: 'cinco', modo: 'agendar', ...localIn(120) },
    ];
    const body = await toolOk<{ criados: { indice: number; status: string }[]; recusados: ToolError[] }>(
      'criar_posts_em_lote',
      { subconta_id: w.locA1, posts },
    );
    expect(body.criados.map((c) => [c.indice, c.status])).toEqual([
      [0, 'DRAFT'],
      [4, 'SCHEDULED'],
    ]);
    expect(body.recusados.map((r) => [r.indice, r.codigo])).toEqual([
      [1, 'MCP_SCHEDULE_TOO_SOON'],
      [2, 'SOCIAL_ACCOUNT_NOT_FOUND'],
      [3, 'VALIDATION_ERROR'],
    ]);
    expect(body.recusados[2]!.campo).toBe('contas');
    expect(await db.post.count({ where: { locationId: w.locA1 } })).toBe(2);
    expect((await toolError('criar_posts_em_lote', { subconta_id: w.locA1, posts: [] })).codigo).toBe(
      'VALIDATION_ERROR',
    );
  });

  it('[MCP-NF1] lote de 31 posts agendados em até 10 s', async () => {
    const posts = Array.from({ length: 31 }, (_, i) => ({
      contas: [{ conta_id: w.fbA1, formato: 'TEXT' }],
      legenda: `Post ${i + 1} do mês`,
      tags: ['mês'],
      modo: 'agendar',
      data: dayAhead(i + 1),
      hora: '09:00',
    }));
    const started = Date.now();
    const body = await toolOk<{ criados: unknown[]; recusados: unknown[] }>('criar_posts_em_lote', {
      subconta_id: w.locA1,
      posts,
    });
    const elapsed = Date.now() - started;
    expect(body.recusados).toEqual([]);
    expect(body.criados).toHaveLength(31);
    expect(elapsed).toBeLessThan(10_000);
    expect(await db.postTag.count({ where: { locationId: w.locA1 } })).toBe(1);
  });
});

describe('editar e apagar (MCP-03.6, MCP-03.7)', () => {
  async function seedPost(status: 'DRAFT' | 'PUBLISHED' | 'PUBLISHING') {
    const post = await db.post.create({
      data: { locationId: w.locA1, caption: 'antes', createdBy: w.owner },
    });
    await db.postTarget.create({
      data: {
        postId: post.id,
        locationId: w.locA1,
        accountId: w.fbA1,
        platform: 'FACEBOOK',
        format: 'TEXT',
        status,
        runAt: status === 'DRAFT' ? null : new Date(),
        ...(status === 'PUBLISHED' && { publishedAt: new Date(), externalId: randomUUID() }),
      },
    });
    return post.id;
  }

  it('[MCP-03.6] rascunho: legenda, tags, categoria e dia; versão velha é recusada', async () => {
    const postId = await seedPost('DRAFT');
    const edited = await toolOk<{ versao: number; data: string; hora: string; status: string }>(
      'editar_post',
      {
        subconta_id: w.locA1,
        post_id: postId,
        versao: 1,
        legenda: 'depois',
        tags: ['nova'],
        data: dayAhead(4),
        hora: '08:00',
      },
    );
    expect(edited).toMatchObject({ versao: 2, data: dayAhead(4), hora: '08:00', status: 'DRAFT' });
    const post = await db.post.findUniqueOrThrow({ where: { id: postId }, include: { tagLinks: true } });
    expect(post.caption).toBe('depois');
    expect(post.tagLinks).toHaveLength(1);
    const labels = await db.auditLog.findFirstOrThrow({
      where: { action: 'post.labels_changed', entityId: postId },
    });
    expect(labels.data).toMatchObject({ via: 'mcp' });

    const stale = await toolError('editar_post', {
      subconta_id: w.locA1,
      post_id: postId,
      versao: 1,
      legenda: 'x',
    });
    expect(stale).toMatchObject({ codigo: 'POST_VERSION_CONFLICT', campo: 'versao' });
    expect((await db.post.findUniqueOrThrow({ where: { id: postId } })).caption).toBe('depois');
  });

  it('[MCP-03.6] agendado: reagendar segue os 15 min; publicado ou em envio é recusado', async () => {
    const created = await toolOk<{ post_id: string; versao: number }>(
      'criar_post',
      fbPost({ modo: 'agendar', ...localIn(60) }),
    );
    const soon = await toolError('editar_post', {
      subconta_id: w.locA1,
      post_id: created.post_id,
      versao: created.versao,
      ...localIn(5),
    });
    expect(soon.codigo).toBe('MCP_SCHEDULE_TOO_SOON');
    const target = localIn(180);
    const moved = await toolOk<{ data: string; hora: string; status: string }>('editar_post', {
      subconta_id: w.locA1,
      post_id: created.post_id,
      versao: created.versao,
      ...target,
    });
    expect(moved).toMatchObject({ ...target, status: 'SCHEDULED' });
    expect(
      await db.auditLog.count({ where: { action: 'post.rescheduled', entityId: created.post_id } }),
    ).toBe(1);

    for (const status of ['PUBLISHED', 'PUBLISHING'] as const) {
      const postId = await seedPost(status);
      const err = await toolError('editar_post', {
        subconta_id: w.locA1,
        post_id: postId,
        versao: 1,
        legenda: 'x',
      });
      expect(err.codigo, status).toBe('MCP_POST_NOT_EDITABLE');
    }
  });

  it('[MCP-03.2][MCP-03.3] conta nova num agendado que sai em menos de 15 min, ou retido com horário passado, é recusada (não publica na hora)', async () => {
    const fbExtra = await account(w.locA1, 'FACEBOOK');
    const contas = [
      { conta_id: w.fbA1, formato: 'TEXT' },
      { conta_id: fbExtra, formato: 'TEXT' },
    ];
    const created = await toolOk<{ post_id: string; versao: number }>(
      'criar_post',
      fbPost({ modo: 'agendar', ...localIn(60) }),
    );
    const postId = created.post_id;
    const setTarget = (data: { runAt: Date; status?: 'SCHEDULED' | 'ON_HOLD' }) =>
      db.postTarget.updateMany({
        where: { postId },
        data: {
          runAt: data.runAt,
          status: data.status ?? 'SCHEDULED',
          holdReason: data.status === 'ON_HOLD' ? 'ACCOUNT_NEEDS_REAUTH' : null,
        },
      });

    // A equipe deixou o post para daqui a 5 min; e depois retido, com o horário já passado.
    for (const state of [
      { runAt: new Date(Date.now() + 5 * 60_000) },
      { runAt: new Date(Date.now() - 10 * 60_000), status: 'ON_HOLD' as const },
    ]) {
      await setTarget(state);
      const err = await toolError('editar_post', {
        subconta_id: w.locA1,
        post_id: postId,
        versao: created.versao,
        contas,
        // Nem reagendando junto: a conta nova entraria no horário atual antes de mover.
        ...localIn(120),
      });
      expect(err, JSON.stringify(state)).toMatchObject({ codigo: 'MCP_SCHEDULE_TOO_SOON', campo: 'contas' });
      expect(await db.postTarget.count({ where: { postId, accountId: fbExtra } })).toBe(0);
    }

    // Com o post a 15 min ou mais, a conta nova entra no mesmo horário.
    await setTarget({ runAt: new Date(Date.now() + 60 * 60_000) });
    await toolOk('editar_post', { subconta_id: w.locA1, post_id: postId, versao: created.versao, contas });
    expect(await db.postTarget.findFirstOrThrow({ where: { postId, accountId: fbExtra } })).toMatchObject({
      status: 'SCHEDULED',
    });
  });

  it.each([
    ['CLIENT', 'PENDING_CLIENT'],
    ['CLIENT', 'APPROVED'],
    ['INTERNAL_AND_CLIENT', 'PENDING_CLIENT'],
    ['INTERNAL_AND_CLIENT', 'APPROVED'],
  ] as [ApprovalMode, 'PENDING_CLIENT' | 'APPROVED'][])(
    '[MCP-03.6][MCP-03.7][MCP-03.3] modo %s, post %s: editar e apagar recusados, nada muda',
    async (mode, approvalStatus) => {
      await db.location.update({ where: { id: w.locA1 }, data: { approvalMode: mode } });
      const created = await toolOk<{ post_id: string }>(
        'criar_post',
        fbPost({ modo: 'agendar', ...localIn(90) }),
      );
      await db.post.update({
        where: { id: created.post_id },
        data: { approvalStatus, approvedVersion: approvalStatus === 'APPROVED' ? 1 : null },
      });
      const expected = {
        codigo: 'MCP_POST_IN_CLIENT_APPROVAL',
        mensagem: 'Este post já está com o cliente para aprovação ou foi aprovado por ele. Edite pelo CRM.',
        campo: 'post_id',
      };
      for (const args of [{ legenda: 'Legenda nova' }, { ...localIn(240) }, { tags: ['nova'] }]) {
        const err = await toolError('editar_post', {
          subconta_id: w.locA1,
          post_id: created.post_id,
          versao: 1,
          ...args,
        });
        expect(err, JSON.stringify(args)).toEqual(expected);
      }
      expect(await toolError('apagar_post', { subconta_id: w.locA1, post_id: created.post_id })).toEqual(
        expected,
      );
      const post = await db.post.findUniqueOrThrow({
        where: { id: created.post_id },
        include: { targets: true, tagLinks: true },
      });
      expect(post).toMatchObject({ version: 1, approvalStatus, deletedAt: null, caption: fbPost().legenda });
      expect(post.targets.map((t) => t.status)).toEqual(['SCHEDULED']);
      expect(post.tagLinks).toEqual([]);
      expect(await db.postApprovalEvent.count({ where: { postId: created.post_id, action: 'RESET' } })).toBe(
        0,
      );
    },
  );

  it('[MCP-03.6][MCP-03.3] fora do cliente segue editável: INTERNAL aprovado volta a PENDING_INTERNAL; pendente interno ou ajuste pedido nos modos com cliente', async () => {
    const cases: [ApprovalMode, 'APPROVED' | 'PENDING_INTERNAL' | 'CHANGES_REQUESTED' | 'NONE', string][] = [
      ['INTERNAL', 'APPROVED', 'PENDING_INTERNAL'],
      ['INTERNAL_AND_CLIENT', 'PENDING_INTERNAL', 'PENDING_INTERNAL'],
      ['INTERNAL_AND_CLIENT', 'CHANGES_REQUESTED', 'CHANGES_REQUESTED'],
      ['CLIENT', 'CHANGES_REQUESTED', 'CHANGES_REQUESTED'],
      ['CLIENT', 'NONE', 'NONE'],
    ];
    for (const [mode, from, to] of cases) {
      await db.location.update({ where: { id: w.locA1 }, data: { approvalMode: mode } });
      const created = await toolOk<{ post_id: string }>(
        'criar_post',
        fbPost({ modo: 'agendar', ...localIn(90) }),
      );
      await db.post.update({
        where: { id: created.post_id },
        data: { approvalStatus: from, approvedVersion: from === 'APPROVED' ? 1 : null },
      });
      const edited = await toolOk<{ aprovacao: string; status: string }>('editar_post', {
        subconta_id: w.locA1,
        post_id: created.post_id,
        versao: 1,
        legenda: 'Legenda nova',
      });
      expect(edited, `${mode}|${from}`).toMatchObject({ aprovacao: to, status: 'SCHEDULED' });
      await toolOk('apagar_post', { subconta_id: w.locA1, post_id: created.post_id });
    }
  });

  it('[MCP-03.7] apaga rascunho e agendado (cancela e apaga); recusa publicado e em envio', async () => {
    const draft = await seedPost('DRAFT');
    expect(await toolOk('apagar_post', { subconta_id: w.locA1, post_id: draft })).toEqual({
      post_id: draft,
      apagado: true,
    });
    const scheduled = await toolOk<{ post_id: string }>(
      'criar_post',
      fbPost({ modo: 'agendar', ...localIn(60) }),
    );
    await toolOk('apagar_post', { subconta_id: w.locA1, post_id: scheduled.post_id });
    const gone = await db.post.findUniqueOrThrow({
      where: { id: scheduled.post_id },
      include: { targets: true },
    });
    expect(gone.deletedAt).not.toBeNull();
    expect(gone.targets.map((t) => t.status)).toEqual(['CANCELED']);
    for (const action of ['post.canceled', 'post.deleted']) {
      const audit = await db.auditLog.findFirstOrThrow({ where: { action, entityId: scheduled.post_id } });
      expect(audit.data).toMatchObject({ via: 'mcp', mcpAuthorizationId: w.authorizationId });
    }
    for (const status of ['PUBLISHED', 'PUBLISHING'] as const) {
      const postId = await seedPost(status);
      expect((await toolError('apagar_post', { subconta_id: w.locA1, post_id: postId })).codigo).toBe(
        'MCP_POST_NOT_DELETABLE',
      );
      expect((await db.post.findUniqueOrThrow({ where: { id: postId } })).deletedAt).toBeNull();
    }
    // Já apagado não existe mais.
    expect((await toolError('apagar_post', { subconta_id: w.locA1, post_id: draft })).codigo).toBe(
      'POST_NOT_FOUND',
    );
  });
});

describe('enviar_midia (MCP-03.0)', () => {
  const storage = () => app.get(StorageAdapter);

  it('[MCP-03.0][MCP-03.8] base64: grava pronto, com chave do servidor, e serve no post', async () => {
    const body = await toolOk<{ midia_id: string; tipo: string; tamanho_bytes: number }>('enviar_midia', {
      subconta_id: w.locA1,
      nome: 'post-dia-5.png',
      conteudo_base64: PNG.toString('base64'),
    });
    expect(body).toMatchObject({ tipo: 'IMAGEM', tamanho_bytes: PNG.length });
    const asset = await db.asset.findUniqueOrThrow({ where: { id: body.midia_id } });
    expect(asset).toMatchObject({
      status: 'READY',
      mime: 'image/png',
      storageKey: `locations/${w.locA1}/assets/${body.midia_id}`,
      createdBy: w.owner,
    });
    expect(await storage().head(asset.storageKey)).toEqual({ sizeBytes: PNG.length, mime: 'image/png' });
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'asset.uploaded', entityId: body.midia_id },
    });
    expect(audit.data).toMatchObject({ via: 'mcp', mcpAuthorizationId: w.authorizationId });
    const post = await toolOk<{ post_id: string }>('criar_post', fbPost({ midia_ids: [body.midia_id] }));
    expect(await db.postMedia.count({ where: { postId: post.post_id, assetId: body.midia_id } })).toBe(1);
  });

  it('[MCP-03.0] recusa tipo falso pela assinatura, nome de outro tipo, os dois ou nenhum, e acima de 8 MB', async () => {
    const text = Buffer.from('isto é texto, não imagem').toString('base64');
    expect(
      (await toolError('enviar_midia', { subconta_id: w.locA1, nome: 'foto.jpg', conteudo_base64: text }))
        .codigo,
    ).toBe('MCP_MEDIA_TYPE_NOT_ALLOWED');
    expect(
      (
        await toolError('enviar_midia', {
          subconta_id: w.locA1,
          nome: 'foto.png',
          conteudo_base64: JPEG.toString('base64'),
        })
      ).codigo,
    ).toBe('MCP_MEDIA_TYPE_MISMATCH');
    expect(
      (
        await toolError('enviar_midia', {
          subconta_id: w.locA1,
          nome: 'foto.gif',
          conteudo_base64: JPEG.toString('base64'),
        })
      ).codigo,
    ).toBe('MCP_MEDIA_TYPE_NOT_ALLOWED');
    expect((await toolError('enviar_midia', { subconta_id: w.locA1, nome: 'a.png' })).codigo).toBe(
      'VALIDATION_ERROR',
    );
    const big = Buffer.alloc(8 * 1024 * 1024 + 10);
    PNG.copy(big);
    const tooBig = await toolError('enviar_midia', {
      subconta_id: w.locA1,
      nome: 'grande.png',
      conteudo_base64: big.toString('base64'),
    });
    expect(tooBig).toMatchObject({ codigo: 'VALIDATION_ERROR', campo: 'conteudo_base64' });
    expect(await db.asset.count({ where: { locationId: w.locA1 } })).toBe(0);
  });

  it('[MCP-03.0] link https: baixa do servidor de teste e grava; recusa privado, IP da VPS, redirecionamento interno, http, tipo falso e tamanho', async () => {
    const ok = await toolOk<{ midia_id: string }>('enviar_midia', {
      subconta_id: w.locA1,
      nome: 'do-link.png',
      url: 'https://midia.exemplo.com/foto.png',
    });
    expect((await db.asset.findUniqueOrThrow({ where: { id: ok.midia_id } })).status).toBe('READY');

    const refused: [string, string][] = [
      ['https://127.0.0.1/foto.png', 'MCP_MEDIA_URL_NOT_ALLOWED'],
      ['https://[::1]/foto.png', 'MCP_MEDIA_URL_NOT_ALLOWED'],
      ['https://interno.exemplo.com/foto.png', 'MCP_MEDIA_URL_NOT_ALLOWED'],
      ['https://vps.exemplo.com/foto.png', 'MCP_MEDIA_URL_NOT_ALLOWED'],
      ['https://midia.exemplo.com/para-dentro', 'MCP_MEDIA_URL_NOT_ALLOWED'],
      ['https://midia.exemplo.com/texto.jpg', 'MCP_MEDIA_TYPE_NOT_ALLOWED'],
      ['https://midia.exemplo.com/enorme.mp4', 'MCP_MEDIA_TOO_LARGE'],
      ['https://midia.exemplo.com/nao-existe.png', 'MCP_MEDIA_DOWNLOAD_FAILED'],
    ];
    for (const [url, codigo] of refused) {
      const err = await toolError('enviar_midia', { subconta_id: w.locA1, nome: 'x.png', url });
      expect(err.codigo, url).toBe(codigo);
    }
    const plain = await toolError('enviar_midia', {
      subconta_id: w.locA1,
      nome: 'x.png',
      url: 'http://midia.exemplo.com/foto.png',
    });
    expect(plain.codigo).toBe('VALIDATION_ERROR');
    expect(await db.asset.count({ where: { locationId: w.locA1 } })).toBe(1);
  });
});

describe('enviar_midia simultâneos (MCP-03.0)', () => {
  const slow = (path: string) =>
    tool('enviar_midia', {
      subconta_id: w.locA1,
      nome: 'lento.png',
      url: `https://midia.exemplo.com${path}`,
    });
  const base64 = (nome: string) =>
    tool('enviar_midia', { subconta_id: w.locA1, nome, conteudo_base64: PNG.toString('base64') });

  afterEach(() => {
    releaseSlow();
    app.get(McpMediaSlots).waitMs = MCP_MEDIA.queueWaitMs;
  });

  it('[MCP-03.0] no máximo 2 ao mesmo tempo: a terceira espera na fila e, sem vaga no prazo, recebe MCP_MEDIA_BUSY; a vaga volta mesmo com erro', async () => {
    const slots = app.get(McpMediaSlots);
    expect([slots.limit, slots.waitMs]).toEqual([2, 30_000]);
    slots.waitMs = 400;

    const first = slow('/lento.png');
    const second = slow('/lento-falha.png');
    await vi.waitFor(() => expect(slowPending).toHaveLength(2), { timeout: 5_000 });
    expect(slots.inUse).toBe(2);

    // Sem vaga no prazo: erro de ferramenta, nada gravado.
    const started = Date.now();
    const busy = await base64('ocupado.png');
    expect(busy.ok).toBe(false);
    expect(busy.body).toEqual({
      codigo: 'MCP_MEDIA_BUSY',
      mensagem: 'Outra mídia está sendo enviada. Tente de novo em instantes.',
    });
    expect(MCP_ERROR_MESSAGES.MCP_MEDIA_BUSY).toBe(busy.body.mensagem);
    expect(Date.now() - started).toBeGreaterThanOrEqual(350);
    expect(slots.waiting).toBe(0);

    // Com prazo, a próxima espera na fila e entra quando uma vaga abre.
    slots.waitMs = 10_000;
    const queued = base64('na-fila.png');
    await vi.waitFor(() => expect(slots.waiting).toBe(1), { timeout: 5_000 });
    releaseSlow();
    const [ok, failed, afterQueue] = await Promise.all([first, second, queued]);
    expect(ok.ok).toBe(true);
    expect(failed).toMatchObject({ ok: false, body: { codigo: 'MCP_MEDIA_DOWNLOAD_FAILED' } });
    expect(afterQueue.ok, JSON.stringify(afterQueue.body)).toBe(true);

    // Todas as vagas devolvidas (inclusive a do download que falhou).
    expect([slots.inUse, slots.waiting]).toEqual([0, 0]);
    expect((await base64('depois.png')).ok).toBe(true);
    expect(await db.asset.count({ where: { locationId: w.locA1 } })).toBe(3);
  });
});

describe('limites e logs (MCP-05.3, MCP-05.5)', () => {
  it('[MCP-05.3] mcp_tools: 60 chamadas por minuto por autorização, 429 com Retry-After; outra autorização segue', async () => {
    for (let i = 0; i < RATE_LIMITS.mcp_tools.limit; i++) {
      const res = await rpc(w.token, rpcCall('listar_subcontas', {}, i));
      expect(res.status, `chamada ${i + 1}`).toBe(200);
    }
    const limited = await rpc(w.token, rpcCall('listar_subcontas', {}));
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    // Só a chamada de ferramenta conta: a lista continua.
    expect((await rpc(w.token, { jsonrpc: '2.0', id: 9, method: 'tools/list' })).status).toBe(200);
    const other = await grant(w.agencyA, w.owner);
    expect((await rpc(other.token, rpcCall('listar_subcontas', {}))).status).toBe(200);
    const keys = await redis.keys('rl:mcp_tools:*');
    expect(keys.sort()).toEqual(
      [`rl:mcp_tools:mcp:${other.authorizationId}`, `rl:mcp_tools:mcp:${w.authorizationId}`].sort(),
    );
  });

  it('[MCP-05.3] mcp_media: 30 envios de mídia por hora por autorização', async () => {
    for (let i = 0; i < RATE_LIMITS.mcp_media.limit; i++) {
      // Argumentos inválidos: conta no limite sem gravar nada.
      const res = await rpc(w.token, rpcCall('enviar_midia', { subconta_id: w.locA1, nome: 'a.png' }, i));
      expect(res.status, `envio ${i + 1}`).toBe(200);
    }
    const limited = await rpc(w.token, rpcCall('enviar_midia', { subconta_id: w.locA1, nome: 'a.png' }));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(3000);
    expect((await rpc(w.token, rpcCall('listar_subcontas', {}))).status).toBe(200);
  });

  it('[MCP-05.3] lote JSON-RPC é recusado: não roda várias ferramentas contando uma chamada só', async () => {
    const batch = Array.from({ length: 5 }, (_, i) =>
      rpcCall('criar_post', fbPost({ legenda: `lote ${i}` }), i),
    );
    const res = await rpc(w.token, batch);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe(-32600);
    expect(await db.post.count({ where: { locationId: w.locA1 } })).toBe(0);
  });

  it('[MCP-05.3] corpo acima de 1 MB só com token do conector: sem ele, 413 antes de ler tudo', async () => {
    const big = rpcCall('listar_subcontas', { preenchimento: 'a'.repeat(2 * 1024 * 1024) });
    expect((await rpc(undefined, big)).status).toBe(413);
    expect((await rpc('crm_qualquer', big)).status).toBe(413);
    const withToken = await rpc(w.token, big);
    expect(withToken.status).toBe(200);
    expect(JSON.stringify(withToken.body)).toContain('VALIDATION_ERROR');
  });

  it('[MCP-05.5] o log tem ferramenta, sub-conta, autorização, duração e resultado; nunca token, legenda ou argumentos', async () => {
    const log = vi.spyOn(Logger.prototype, 'log');
    const error = vi.spyOn(Logger.prototype, 'error');
    await toolOk('criar_post', fbPost({ legenda: 'Legenda secreta do cliente', tags: ['tag-secreta'] }));
    await toolError(
      'criar_post',
      fbPost({ legenda: 'Outra legenda secreta', modo: 'agendar', ...localIn(1) }),
    );
    const entries = log.mock.calls
      .map(([entry]) => entry as { msg?: string })
      .filter((entry) => entry?.msg === 'mcp_tool');
    expect(entries).toEqual([
      {
        msg: 'mcp_tool',
        tool: 'criar_post',
        locationId: w.locA1,
        authorizationId: w.authorizationId,
        durationMs: expect.any(Number),
        result: 'ok',
      },
      expect.objectContaining({ tool: 'criar_post', result: 'error', code: 'MCP_SCHEDULE_TOO_SOON' }),
    ]);
    const everything = JSON.stringify([...log.mock.calls, ...error.mock.calls]);
    expect(everything).not.toMatch(/secreta|crm_mcp_/);
    expect(everything).not.toContain(w.token);
  });
});

describe('colaboradores (spec 16, COL-01.5)', () => {
  const igPost = (colaboradores: string[], extra: Record<string, unknown> = {}) => ({
    subconta_id: w.locA1,
    contas: [{ conta_id: w.igA1, formato: 'PHOTO', colaboradores }],
    legenda: 'Post em collab',
    ...extra,
  });

  it('[COL-01.5][COL-01.6] criar_post guarda os colaboradores normalizados nas opções; editar_post muda a versão', async () => {
    const body = await toolOk<{ post_id: string; versao: number }>('criar_post', igPost(['@Dra.Ana', 'bia']));
    const target = await db.postTarget.findFirstOrThrow({ where: { postId: body.post_id } });
    expect(target.options).toEqual({ collaborators: ['dra.ana', 'bia'] });

    const edited = await toolOk<{ versao: number }>('editar_post', {
      subconta_id: w.locA1,
      post_id: body.post_id,
      versao: 1,
      contas: [{ conta_id: w.igA1, formato: 'PHOTO', colaboradores: ['carla'] }],
    });
    expect(edited.versao).toBe(2);
    const after = await db.postTarget.findFirstOrThrow({ where: { postId: body.post_id } });
    expect(after.options).toEqual({ collaborators: ['carla'] });
  });

  it('[COL-01.5][COL-01.2] recusa @ inválido, 4º colaborador e o próprio @ da conta, sem criar nada', async () => {
    for (const colaboradores of [['ana..bia'], ['a', 'b', 'c', 'd'], ['@Clinica']]) {
      const error = await toolError('criar_post', igPost(colaboradores));
      expect(error.codigo, colaboradores.join(',')).toBe('VALIDATION_ERROR');
    }
    expect(await db.post.count({ where: { locationId: w.locA1 } })).toBe(0);
  });

  it('[COL-01.5][COL-01.3] colaboradores numa conta do Facebook são recusados', async () => {
    const error = await toolError(
      'criar_post',
      fbPost({ contas: [{ conta_id: w.fbA1, formato: 'TEXT', colaboradores: ['ana'] }] }),
    );
    expect(error.codigo).toBe('VALIDATION_ERROR');
    expect(await db.post.count({ where: { locationId: w.locA1 } })).toBe(0);
  });
});
