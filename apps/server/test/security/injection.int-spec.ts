/**
 * Suíte de injeção (FND-08.1, FND-08.2, FND-08.4): payloads em todo campo que o cliente controla.
 * Cada resposta é 400 ou trata o texto como literal; nunca há 5xx nem erro no log, e no fim as
 * tabelas continuam inteiras.
 */
import { randomUUID } from 'node:crypto';
import { type INestApplication, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { MCP_OAUTH_ERRORS } from '@crmsociais/shared';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { listRoutes } from '../routes';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

const SQL_PAYLOADS = ["' OR 1=1 --", "'; DROP TABLE users; --", '1; SELECT pg_sleep(5)', '" OR ""="'];
const LIKE_PAYLOADS = ['%', '_', '\\', '%%', "%' --"];
const UNICODE_PAYLOADS = ['ʼ OR 1=1 －－', 'ａｄｍｉｎ＇', '💉 DROP', '‮gpj.exe'];
const NULL_BYTE = 'abc\u0000def';
const PAYLOADS = [...SQL_PAYLOADS, ...LIKE_PAYLOADS, ...UNICODE_PAYLOADS, NULL_BYTE];

const BAD_UUIDS = [
  ...SQL_PAYLOADS,
  '%',
  '_',
  NULL_BYTE,
  '💉',
  'abc',
  '00000000-0000-0000-0000-00000000000g',
  `${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}' --`,
];

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
/** Resposta aceita além do 400 `VALIDATION_ERROR`: o texto chegou ao domínio como literal. */
type Outcome = [status: number, code?: string];
/** No formato do convite ao cliente, mas de convite nenhum: chega ao domínio e vira `INVITE_INVALID`. */
const CONNECT_TOKEN = `${'A'.repeat(22)}.${'A'.repeat(22)}.${'A'.repeat(43)}`;
const CONNECT_INVALID: Outcome[] = [[400, 'INVITE_INVALID']];

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let ownerId: string;
let memberId: string;
let baseline: Record<string, number>;
let userEmails: string[];

/** Tabelas que nenhuma tentativa pode esvaziar nem encher. */
const countTables = async () => ({
  agencies: await db.agency.count(),
  locations: await db.location.count(),
  users: await db.user.count(),
  locationUsers: await db.locationUser.count(),
  userInvites: await db.userInvite.count(),
  refreshTokens: await db.refreshToken.count(),
  assets: await db.asset.count(),
});

const errorLog = () => vi.spyOn(Logger.prototype, 'error');
let logged: ReturnType<typeof errorLog>;

interface Send {
  body?: object | string;
  query?: Record<string, string | string[]>;
  anonymous?: boolean;
  cookie?: string;
}

const ownerToken = () =>
  new JwtService().sign(
    { sub: ownerId, agencyId: ids.agencyA, agencyRole: 'OWNER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );

async function send(method: Method, path: string, { body, query, anonymous, cookie }: Send = {}) {
  // Os limites de requisição têm suíte própria: aqui eles não podem esconder a resposta.
  await redis.flushdb();
  // Rotas fora do prefixo (`/api/mcp`, spec 14) já vêm com o caminho inteiro.
  const req = request(app.getHttpServer())[method](path.startsWith('/api/') ? path : `/api/v1${path}`);
  if (!anonymous) {
    void req.set('Authorization', `Bearer ${ownerToken()}`);
  }
  if (cookie) void req.set('Cookie', cookie);
  if (query) void req.query(query);
  if (typeof body === 'string') return req.set('Content-Type', 'application/json').send(body);
  return body ? req.send(body) : req;
}

/** `field`: quando a recusa é do schema, ela tem de apontar o campo atacado, não outro. */
function expectRefused(res: request.Response, context: string, also: Outcome[] = [], field?: string) {
  const got = `${res.status} ${(res.body as { error?: { code?: string } }).error?.code ?? ''}`.trim();
  const accepted = [[400, 'VALIDATION_ERROR'] as Outcome, ...also].map(([s, c]) => `${s} ${c ?? ''}`.trim());
  expect(accepted, `${context} → ${got} ${JSON.stringify(res.body)}`).toContain(got);
  const { code, details } = (res.body as { error: { code: string; details?: Array<{ path: string }> } })
    .error;
  if (field && code === 'VALIDATION_ERROR') {
    // Campo de lista: o erro pode cair no item (`status.0`).
    expect(
      details?.map((d) => d.path.replace(/\.\d+$/, '')),
      `${context} ${JSON.stringify(details)}`,
    ).toContain(field);
  }
}

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
  ids = await seedTenants(db);
  const suffix = ids.agencyA.slice(0, 8);
  ownerId = (
    await db.user.create({
      data: {
        agencyId: ids.agencyA,
        agencyRole: 'OWNER',
        name: 'Dona',
        email: `dona-${suffix}@teste.local`,
        passwordHash: 'hash-de-mentira',
      },
    })
  ).id;
  memberId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  // Um nome com cada curinga do LIKE, para provar que a busca é literal.
  await db.location.createMany({
    data: [
      { agencyId: ids.agencyA, name: 'Clínica 100% Saúde' },
      { agencyId: ids.agencyA, name: 'Clínica sub_conta' },
    ],
  });
  await db.user.create({
    data: {
      agencyId: ids.agencyA,
      agencyRole: 'MEMBER',
      name: '100% _ Literal',
      email: `lit-${suffix}@teste.local`,
    },
  });
  await db.asset.updateMany({
    where: { id: ids.assetA1 },
    data: { status: 'READY', fileName: '50%_off\\.jpg' },
  });
  userEmails = (await db.user.findMany({ select: { email: true } })).map((u) => u.email).sort();
  baseline = await countTables();
});

beforeEach(() => {
  logged = errorLog();
});

afterEach(() => {
  // Um erro de banco vira 500 e passa pelo log de erro do filtro.
  expect(logged.mock.calls).toEqual([]);
  vi.restoreAllMocks();
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

interface SearchCase {
  path: () => string;
  /** Todos os textos pesquisáveis que quem pede alcança nesta lista. */
  haystack: () => Promise<Array<{ id: string; texts: string[] }>>;
}

const SEARCHES: Record<string, SearchCase> = {
  'GET /locations': {
    path: () => '/locations',
    haystack: async () =>
      (await db.location.findMany({ where: { agencyId: ids.agencyA, status: 'ACTIVE' } })).map((l) => ({
        id: l.id,
        texts: [l.name],
      })),
  },
  'GET /users': {
    path: () => '/users',
    haystack: async () =>
      (await db.user.findMany({ where: { agencyId: ids.agencyA } })).map((u) => ({
        id: u.id,
        texts: [u.name, u.email],
      })),
  },
  'GET /locations/:locationId/assets': {
    path: () => `/locations/${ids.locationA1}/assets`,
    haystack: async () =>
      (await db.asset.findMany({ where: { locationId: ids.locationA1, status: 'READY' } })).map((a) => ({
        id: a.id,
        texts: [a.fileName],
      })),
  },
};

describe('[FND-08.4] busca', () => {
  it.each(Object.keys(SEARCHES))(
    '[FND-08.2][FND-08.4] %s trata `search` como texto literal',
    async (name) => {
      const { path, haystack } = SEARCHES[name]!;
      const rows = await haystack();
      for (const payload of PAYLOADS) {
        const res = await send('get', path(), { query: { search: payload, pageSize: '100' } });
        if (payload === NULL_BYTE) {
          expectRefused(res, `${name} search=byte nulo`);
          continue;
        }
        expect(res.status, `${name} search=${payload} ${JSON.stringify(res.body)}`).toBe(200);
        const expected = rows
          .filter((row) =>
            row.texts.some((text) => text.toLowerCase().includes(payload.trim().toLowerCase())),
          )
          .map((row) => row.id);
        const found = (res.body as { items: Array<{ id: string }> }).items.map((item) => item.id);
        expect(found.sort(), `${name} search=${payload}`).toEqual(expected.sort());
      }
    },
  );

  it('[FND-08.4] o curinga encontra só o nome que o contém de verdade', async () => {
    const res = await send('get', '/locations', { query: { search: '%' } });
    expect((res.body as { items: Array<{ name: string }> }).items.map((i) => i.name)).toEqual([
      'Clínica 100% Saúde',
    ]);
  });
});

/** Todo campo de query que não é texto livre. */
const QUERY_FIELDS: Record<string, { path: () => string; fields: string[] }> = {
  'GET /locations': { path: () => '/locations', fields: ['status', 'page', 'pageSize'] },
  'GET /users': { path: () => '/users', fields: ['agencyRole', 'status', 'sort', 'page', 'pageSize'] },
  // Spec 07 (REL-05.2): o período é uma lista fechada.
  'GET /agency/overview': { path: () => '/agency/overview', fields: ['preset'] },
  // Spec 09 (NOT-05.3): cursor opaco, limite e o filtro de não lidas.
  'GET /me/notifications': { path: () => '/me/notifications', fields: ['cursor', 'limit', 'unread'] },
  'GET /audit-logs': {
    path: () => '/audit-logs',
    fields: ['locationId', 'userId', 'action', 'from', 'to', 'page', 'pageSize'],
  },
  'GET /locations/:locationId/assets': {
    path: () => `/locations/${ids.locationA1}/assets`,
    fields: ['kind', 'sort', 'page', 'pageSize'],
  },
  'GET /locations/:locationId/approval-links': {
    path: () => `/locations/${ids.locationA1}/approval-links`,
    fields: ['page', 'pageSize'],
  },
  'GET /locations/:locationId/connect-invites': {
    path: () => `/locations/${ids.locationA1}/connect-invites`,
    fields: ['page', 'pageSize'],
  },
  'GET /locations/:locationId/posts': {
    path: () => `/locations/${ids.locationA1}/posts`,
    fields: [
      'from',
      'to',
      'status',
      'accountIds',
      'platform',
      'approval',
      'categoryIds',
      'tagIds',
      'origins',
      'page',
      'pageSize',
    ],
  },
  'GET /locations/:locationId/posts/ids': {
    path: () => `/locations/${ids.locationA1}/posts/ids`,
    fields: [
      'from',
      'to',
      'status',
      'accountIds',
      'platform',
      'approval',
      'categoryIds',
      'tagIds',
      'origins',
    ],
  },
  'GET /locations/:locationId/posts/calendar': {
    path: () => `/locations/${ids.locationA1}/posts/calendar`,
    fields: [
      'from',
      'to',
      'status',
      'accountIds',
      'platform',
      'approval',
      'categoryIds',
      'tagIds',
      'origins',
    ],
  },
  'GET /locations/:locationId/posts/conflicts': {
    path: () => `/locations/${ids.locationA1}/posts/conflicts`,
    fields: ['at', 'accountIds', 'excludePostId'],
  },
  'GET /locations/:locationId/metrics/overview': {
    path: () => `/locations/${ids.locationA1}/metrics/overview`,
    fields: ['from', 'to', 'accountIds', 'platforms'],
  },
  'GET /locations/:locationId/metrics/daily': {
    path: () => `/locations/${ids.locationA1}/metrics/daily`,
    fields: ['from', 'to', 'accountIds', 'platforms'],
  },
  'GET /locations/:locationId/metrics/posts': {
    path: () => `/locations/${ids.locationA1}/metrics/posts`,
    fields: ['from', 'to', 'accountIds', 'platforms', 'sort', 'order', 'page', 'pageSize'],
  },
  'GET /locations/:locationId/metrics/posts.csv': {
    path: () => `/locations/${ids.locationA1}/metrics/posts.csv`,
    fields: ['from', 'to', 'accountIds', 'platforms', 'sort', 'order'],
  },
  'GET /locations/:locationId/metrics/breakdown': {
    path: () => `/locations/${ids.locationA1}/metrics/breakdown`,
    fields: ['from', 'to', 'accountIds', 'platforms', 'categoryIds', 'tagIds', 'origins', 'dimension'],
  },
  'GET /locations/:locationId/best-times': {
    path: () => `/locations/${ids.locationA1}/best-times`,
    fields: ['accountIds'],
  },
  'GET /locations/:locationId/reports/monthly': {
    path: () => `/locations/${ids.locationA1}/reports/monthly`,
    fields: ['month'],
  },
  // Spec 13 (MTA-04.2): o mês é `AAAA-MM`.
  'GET /locations/:locationId/goals/progress': {
    path: () => `/locations/${ids.locationA1}/goals/progress`,
    fields: ['month'],
  },
};

describe('[FND-08.1] filtros, ordenação e paginação', () => {
  it.each(Object.keys(QUERY_FIELDS))(
    '[FND-08.2][FND-08.4] %s recusa payload em todo filtro',
    async (name) => {
      const { path, fields } = QUERY_FIELDS[name]!;
      for (const field of fields) {
        for (const payload of PAYLOADS) {
          const res = await send('get', path(), { query: { [field]: payload } });
          expectRefused(res, `${name} ${field}=${JSON.stringify(payload)}`, [], field);
        }
      }
    },
  );

  it.each(Object.keys(QUERY_FIELDS))(
    '[FND-08.1] %s recusa query com chave extra ou repetida',
    async (name) => {
      const path = QUERY_FIELDS[name]!.path();
      const queries = [
        'orderBy=passwordHash',
        'where[agencyId]=x',
        'search[contains]=a',
        'sort=name_asc&sort=name_asc',
        'page=1&page=2',
        '__proto__=1',
        '__proto__[polluted]=1',
        'constructor=1',
      ];
      for (const query of queries) expectRefused(await send('get', `${path}?${query}`), `${name} ?${query}`);
      expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    },
  );
});

/** Cada id de rota, com os demais válidos. */
const ID_PARAMS: Array<{ route: string; method: Method; path: (bad: string) => string; body?: object }> = [
  // Spec 14: pedido do consentimento do Claude e conexões da agência.
  { route: 'GET /mcp/requests/:id', method: 'get', path: (bad) => `/mcp/requests/${bad}` },
  ...(['approve', 'deny'] as const).map((action) => ({
    route: `POST /mcp/requests/:id/${action}`,
    method: 'post' as const,
    path: (bad: string) => `/mcp/requests/${bad}/${action}`,
  })),
  { route: 'DELETE /mcp-authorizations/:id', method: 'delete', path: (bad) => `/mcp-authorizations/${bad}` },
  {
    route: 'POST /me/notifications/:id/read',
    method: 'post',
    path: (bad) => `/me/notifications/${bad}/read`,
  },
  {
    route: 'POST /locations/:locationId/approval-links/:linkId/revoke',
    method: 'post',
    path: (bad) => `/locations/${ids.locationA1}/approval-links/${bad}/revoke`,
  },
  ...(['get', 'delete'] as const).map((method) => ({
    route: `${method.toUpperCase()} /locations/:locationId/assets/:assetId`,
    method,
    path: (bad: string) => `/locations/${ids.locationA1}/assets/${bad}`,
  })),
  {
    route: 'POST /locations/:locationId/assets/:assetId/complete',
    method: 'post',
    path: (bad) => `/locations/${ids.locationA1}/assets/${bad}/complete`,
  },
  {
    route: 'PUT /locations/:locationId/members/:userId',
    method: 'put',
    path: (bad) => `/locations/${ids.locationA1}/members/${bad}`,
    body: { role: 'VIEWER' },
  },
  {
    route: 'DELETE /locations/:locationId/members/:userId',
    method: 'delete',
    path: (bad) => `/locations/${ids.locationA1}/members/${bad}`,
  },
  ...[
    ['GET', '/candidates'],
    ['POST', '/confirm'],
    ['DELETE', ''],
  ].map(([verb, suffix]) => ({
    route: `${verb} /locations/:locationId/social-grants/:grantId${suffix}`,
    method: verb!.toLowerCase() as Method,
    path: (bad: string) => `/locations/${ids.locationA1}/social-grants/${bad}${suffix}`,
    body: verb === 'POST' ? { externalIds: ['fake-facebook'] } : undefined,
  })),
  ...[
    ['POST', '/reconnect'],
    ['GET', '/disconnect-preview'],
    ['POST', '/disconnect'],
  ].map(([verb, suffix]) => ({
    route: `${verb} /locations/:locationId/social-accounts/:accountId${suffix}`,
    method: verb!.toLowerCase() as Method,
    path: (bad: string) => `/locations/${ids.locationA1}/social-accounts/${bad}${suffix}`,
    body: suffix === '/reconnect' ? {} : undefined,
  })),
  ...['candidates', 'confirm'].map((action) => ({
    route: `POST /connect-invites/grants/:grantId/${action}`,
    method: 'post' as const,
    path: (bad: string) => `/connect-invites/grants/${bad}/${action}`,
    body: { token: CONNECT_TOKEN, ...(action === 'confirm' && { externalIds: ['fake-facebook'] }) },
  })),
  {
    route: 'POST /locations/:locationId/connect-invites/:inviteId/revoke',
    method: 'post',
    path: (bad) => `/locations/${ids.locationA1}/connect-invites/${bad}/revoke`,
  },
  ...(['get', 'delete'] as const).map((method) => ({
    route: `${method.toUpperCase()} /locations/:locationId/posts/:postId`,
    method,
    path: (bad: string) => `/locations/${ids.locationA1}/posts/${bad}`,
  })),
  {
    route: 'PATCH /locations/:locationId/posts/:postId',
    method: 'patch',
    path: (bad) => `/locations/${ids.locationA1}/posts/${bad}`,
    body: { version: 1, caption: 'Legenda' },
  },
  {
    route: 'POST /locations/:locationId/posts/:postId/schedule',
    method: 'post',
    path: (bad) => `/locations/${ids.locationA1}/posts/${bad}/schedule`,
    body: { now: true },
  },
  {
    route: 'POST /locations/:locationId/posts/:postId/cancel',
    method: 'post',
    path: (bad) => `/locations/${ids.locationA1}/posts/${bad}/cancel`,
  },
  {
    route: 'POST /locations/:locationId/posts/:postId/targets/:targetId/retry',
    method: 'post',
    path: (bad) => `/locations/${ids.locationA1}/posts/${randomUUID()}/targets/${bad}/retry`,
  },
  {
    route: 'POST /locations/:locationId/posts/:postId/targets/:targetId/resolve',
    method: 'post',
    path: (bad) => `/locations/${ids.locationA1}/posts/${bad}/targets/${randomUUID()}/resolve`,
    body: { action: 'CANCEL' },
  },
  {
    route: 'POST /locations/:locationId/imports/:importId/undo',
    method: 'post',
    path: (bad) => `/locations/${ids.locationA1}/imports/${bad}/undo`,
  },
  {
    route: 'PUT /locations/:locationId/series/:seriesId',
    method: 'put',
    path: (bad) => `/locations/${ids.locationA1}/series/${bad}`,
    body: { fromPostId: randomUUID() },
  },
  {
    route: 'POST /locations/:locationId/posts/:postId/approval',
    method: 'post',
    path: (bad) => `/locations/${ids.locationA1}/posts/${bad}/approval`,
    body: { action: 'SUBMIT', version: 1 },
  },
  {
    route: 'GET /locations/:locationId/posts/:postId/approval-events',
    method: 'get',
    path: (bad) => `/locations/${ids.locationA1}/posts/${bad}/approval-events`,
  },
  {
    route: 'POST /locations/:locationId/series/:seriesId/end',
    method: 'post',
    path: (bad) => `/locations/${ids.locationA1}/series/${bad}/end`,
    body: { fromPostId: randomUUID() },
  },
  // Spec 11: filas evergreen (id da fila e do item).
  ...(
    [
      ['GET', '', undefined],
      ['PATCH', '', { name: 'Fila' }],
      ['DELETE', '', undefined],
      ['POST', '/pause', undefined],
      ['POST', '/resume', undefined],
      ['GET', '/plan', undefined],
      ['POST', '/items', { fromPostId: randomUUID() }],
      ['PUT', '/items/order', { itemIds: [randomUUID()] }],
    ] as const
  ).map(([method, tail, body]) => ({
    route: `${method} /locations/:locationId/queues/:queueId${tail}`,
    method: method.toLowerCase() as Method,
    path: (bad: string) => `/locations/${ids.locationA1}/queues/${bad}${tail}`,
    body,
  })),
  ...(
    [
      ['GET', undefined],
      ['PUT', { version: 1, caption: 'Legenda' }],
      ['DELETE', undefined],
    ] as const
  ).flatMap(([method, body]) => [
    {
      route: `${method} /locations/:locationId/queues/:queueId/items/:itemId`,
      method: method.toLowerCase() as Method,
      path: (bad: string) => `/locations/${ids.locationA1}/queues/${bad}/items/${randomUUID()}`,
      body,
    },
    {
      route: `${method} /locations/:locationId/queues/:queueId/items/:itemId`,
      method: method.toLowerCase() as Method,
      path: (bad: string) => `/locations/${ids.locationA1}/queues/${randomUUID()}/items/${bad}`,
      body,
    },
  ]),
  // Spec 12: categorias, tags e marcação.
  ...(
    [
      ['PATCH', 'categories', { name: 'Categoria' }],
      ['DELETE', 'categories', undefined],
      ['PATCH', 'tags', { name: 'tag' }],
      ['DELETE', 'tags', undefined],
    ] as const
  ).map(([method, kind, body]) => ({
    route: `${method} /locations/:locationId/${kind}/:${kind === 'categories' ? 'categoryId' : 'tagId'}`,
    method: method.toLowerCase() as Method,
    path: (bad: string) => `/locations/${ids.locationA1}/${kind}/${bad}`,
    body,
  })),
  {
    route: 'PUT /locations/:locationId/posts/:postId/labels',
    method: 'put',
    path: (bad) => `/locations/${ids.locationA1}/posts/${bad}/labels`,
    body: { categoryId: null, tagIds: [] },
  },
  {
    route: 'PUT /locations/:locationId/queues/:queueId/items/:itemId/labels',
    method: 'put',
    path: (bad) => `/locations/${ids.locationA1}/queues/${bad}/items/${randomUUID()}/labels`,
    body: { categoryId: null, tagIds: [] },
  },
  {
    route: 'PUT /locations/:locationId/queues/:queueId/items/:itemId/labels',
    method: 'put',
    path: (bad) => `/locations/${ids.locationA1}/queues/${randomUUID()}/items/${bad}/labels`,
    body: { categoryId: null, tagIds: [] },
  },
  // Spec 15: importação do histórico (id da conta e da importação).
  {
    route: 'POST /locations/:locationId/social-accounts/:accountId/history-imports',
    method: 'post',
    path: (bad) => `/locations/${ids.locationA1}/social-accounts/${bad}/history-imports`,
    body: { months: 12 },
  },
  {
    route: 'POST /locations/:locationId/history-imports/:importId/cancel',
    method: 'post',
    path: (bad) => `/locations/${ids.locationA1}/history-imports/${bad}/cancel`,
  },
  { route: 'PATCH /users/:id', method: 'patch', path: (bad) => `/users/${bad}`, body: { name: 'Nome' } },
  ...['resend-invite', 'deactivate', 'activate', 'reset-totp'].map((action) => ({
    route: `POST /users/:id/${action}`,
    method: 'post' as const,
    path: (bad: string) => `/users/${bad}/${action}`,
  })),
];

/** Rotas cujo único id é o da sub-conta. */
const LOCATION_ONLY: Array<[Method, string]> = [
  ['get', '/approval-links'],
  ['post', '/approval-links'],
  ['get', ''],
  ['patch', ''],
  ['post', '/archive'],
  ['post', '/unarchive'],
  ['get', '/members'],
  ['get', '/assets'],
  ['post', '/assets/uploads'],
  ['get', '/social-providers'],
  ['get', '/social-accounts'],
  ['get', '/integration-status'],
  ['post', '/social-oauth/start'],
  ['get', '/connect-invites'],
  ['post', '/connect-invites'],
  ['get', '/posts'],
  ['post', '/posts'],
  ['get', '/posts/calendar'],
  ['get', '/posts/conflicts'],
  ['get', '/posts/ids'],
  ['post', '/posts/bulk'],
  ['get', '/metrics/overview'],
  ['get', '/metrics/daily'],
  ['get', '/metrics/posts'],
  ['get', '/metrics/posts.csv'],
  ['get', '/metrics/breakdown'],
  ['post', '/imports/preview'],
  ['post', '/imports'],
  ['get', '/imports'],
  ['get', '/best-times'],
  ['get', '/reports/monthly'],
  ['post', '/reports/monthly/send'],
  ['get', '/report-settings'],
  ['put', '/report-settings'],
  ['get', '/goals'],
  ['put', '/goals'],
  ['get', '/goals/progress'],
  ['get', '/history-imports'],
  ['post', '/history-imports'],
  ['put', '/approval-mode'],
  ['get', '/queues'],
  ['post', '/queues'],
  ['get', '/categories'],
  ['post', '/categories'],
  ['get', '/tags'],
  ['post', '/tags'],
  ['post', '/tags/resolve'],
];

/**
 * `q` é texto livre (CMP-03.2): os payloads são buscas válidas. A defesa é o parâmetro e o escape do
 * `LIKE`: respondem 200 sem achar nada (o banco não tem essas legendas) e sem erro de SQL.
 */
describe('[CMP-03.2] busca na legenda', () => {
  it.each([
    ['lista', () => `/locations/${ids.locationA1}/posts`, {}],
    ['ids', () => `/locations/${ids.locationA1}/posts/ids`, {}],
    [
      'calendário',
      () => `/locations/${ids.locationA1}/posts/calendar`,
      { from: '2026-12-01', to: '2026-12-31' },
    ],
  ] as const)('[FND-08.2][CMP-03.2] %s trata o termo como texto', async (_name, path, base) => {
    for (const payload of PAYLOADS.filter((p) => p.trim().length >= 3 && !p.includes('\u0000'))) {
      const res = await send('get', path(), { query: { ...base, q: payload } });
      expect(res.status, `q=${JSON.stringify(payload)} → ${JSON.stringify(res.body)}`).toBe(200);
      const found = 'items' in res.body ? res.body.items : res.body.ids;
      expect(found, `q=${JSON.stringify(payload)}`).toEqual([]);
    }
  });
});

describe('[FND-08.4] id de rota', () => {
  it.each(ID_PARAMS)(
    '[FND-08.1][FND-08.4] $route recusa id malformado',
    async ({ route, method, path, body }) => {
      for (const bad of BAD_UUIDS) {
        const res = await send(method, path(encodeURIComponent(bad)), { body });
        expectRefused(res, `${route} id=${JSON.stringify(bad)}`);
      }
    },
  );

  // A sub-conta que não existe responde 404 (FND-06.2), e um id malformado não existe.
  it.each(LOCATION_ONLY)(
    '[FND-08.4] %s /locations/<payload>%s → 404, sem erro de banco',
    async (method, tail) => {
      for (const bad of BAD_UUIDS) {
        const res = await send(method, `/locations/${encodeURIComponent(bad)}${tail}`);
        expect(res.status, `${method} ${JSON.stringify(bad)}${tail}`).toBe(404);
        expect(res.body.error.code).toBe('LOCATION_NOT_FOUND');
      }
    },
  );

  it.each(['/users/%E0%A4%A', '/users/%', `/locations/%zz/assets`])(
    '[FND-08.4] codificação quebrada em %s → 400 no formato da API',
    async (path) => {
      const res = await send('patch', path, { body: { name: 'Nome' } });
      expectRefused(res, path);
    },
  );
});

interface BodyCase {
  method: Method;
  path: () => string;
  valid: () => Record<string, unknown>;
  anonymous?: boolean;
  /** Campos de formato fechado: só 400. */
  strict: string[];
  /** Campos de texto que podem passar pelo schema, com a resposta do domínio aceita. */
  literal?: Record<string, Outcome[]>;
  /** Campos que são lista de texto: `['a']` é do tipo certo e chega ao domínio. */
  listFields?: string[];
}

const INVITE_TOKEN = 'A'.repeat(43);

/** Linha de importação bem formada, com uma conta que não existe (LOP-04.2). */
const IMPORT_ROW = {
  line: 2,
  date: '10/05/2027',
  time: '09:00',
  accounts: 'conta-inexistente',
  caption: 'Legenda',
};

const BODIES: Record<string, BodyCase> = {
  // Spec 08: a sub-conta da suíte está sem aprovação (APPROVAL_DISABLED na criação válida).
  'POST /locations/:locationId/approval-links': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/approval-links`,
    valid: () => ({ fromDate: '2027-05-01', toDate: '2027-05-31' }),
    strict: ['fromDate', 'toDate', 'expiresInDays'],
  },
  'POST /approval-links/inspect': {
    method: 'post',
    path: () => '/approval-links/inspect',
    anonymous: true,
    valid: () => ({ token: CONNECT_TOKEN }),
    strict: ['token'],
  },
  'POST /approval-links/decisions': {
    method: 'post',
    path: () => '/approval-links/decisions',
    anonymous: true,
    valid: () => ({ token: CONNECT_TOKEN, postId: randomUUID(), version: 1, decision: 'APPROVE' }),
    strict: ['token', 'postId', 'version', 'decision'],
    // O comentário é texto livre: chega ao domínio, que recusa o token de link nenhum.
    literal: { comment: [[404, 'APPROVAL_LINK_INVALID']] },
  },
  'POST /auth/login': {
    method: 'post',
    path: () => '/auth/login',
    anonymous: true,
    valid: () => ({ email: `${randomUUID()}@teste.local`, password: 'uma senha qualquer 123' }),
    strict: ['email'],
    literal: { password: [[401, 'INVALID_CREDENTIALS']] },
  },
  'POST /auth/login/totp': {
    method: 'post',
    path: () => '/auth/login/totp',
    anonymous: true,
    valid: () => ({ challengeToken: 'x'.repeat(40), code: '123456' }),
    strict: ['code'],
    literal: {
      challengeToken: [
        [401, 'UNAUTHORIZED'],
        [401, 'TOTP_CHALLENGE_INVALID'],
      ],
    },
  },
  'POST /auth/totp/confirm': {
    method: 'post',
    path: () => '/auth/totp/confirm',
    valid: () => ({ code: '123456' }),
    strict: ['code'],
  },
  'POST /auth/totp/disable': {
    method: 'post',
    path: () => '/auth/totp/disable',
    valid: () => ({ code: '123456' }),
    strict: ['code'],
  },
  'POST /invites/inspect': {
    method: 'post',
    path: () => '/invites/inspect',
    anonymous: true,
    valid: () => ({ token: INVITE_TOKEN }),
    strict: ['token'],
  },
  'POST /invites/accept': {
    method: 'post',
    path: () => '/invites/accept',
    anonymous: true,
    valid: () => ({ token: INVITE_TOKEN, password: 'uma senha bem comprida 123' }),
    strict: ['token'],
    literal: {
      password: [
        [400, 'INVITE_INVALID'],
        [422, 'PASSWORD_POLICY'],
        [400, 'PASSWORD_POLICY'],
      ],
    },
  },
  'POST /locations': {
    method: 'post',
    path: () => '/locations',
    valid: () => ({ name: 'Clínica Nova', timezone: 'America/Sao_Paulo' }),
    strict: ['name', 'timezone'],
  },
  'PATCH /locations/:locationId': {
    method: 'patch',
    path: () => `/locations/${ids.locationA1}`,
    valid: () => ({ timezone: 'America/Sao_Paulo' }),
    strict: ['timezone'],
  },
  'PUT /locations/:locationId/members/:userId': {
    method: 'put',
    path: () => `/locations/${ids.locationA1}/members/${memberId}`,
    valid: () => ({ role: 'EDITOR' }),
    strict: ['role'],
  },
  'POST /users/invite': {
    method: 'post',
    path: () => '/users/invite',
    valid: () => ({ name: 'Pessoa Nova', email: `${randomUUID()}@teste.local`, agencyRole: 'MEMBER' }),
    strict: ['email', 'agencyRole'],
  },
  'PATCH /users/:id': {
    method: 'patch',
    path: () => `/users/${memberId}`,
    valid: () => ({ agencyRole: 'MEMBER' }),
    strict: ['agencyRole'],
  },
  'POST /locations/:locationId/assets/uploads': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/assets/uploads`,
    valid: () => ({ fileName: 'foto.jpg', mime: 'image/jpeg', sizeBytes: 1000 }),
    strict: ['sizeBytes'],
    literal: { mime: [[422, 'MEDIA_TYPE_NOT_ALLOWED']] },
  },
  'POST /locations/:locationId/posts': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/posts`,
    valid: () => ({ caption: 'Legenda', targets: [{ accountId: randomUUID(), format: 'PHOTO' }] }),
    strict: ['mediaAssetIds', 'targets'],
    literal: { caption: [[404, 'SOCIAL_ACCOUNT_NOT_FOUND']] },
    listFields: ['mediaAssetIds', 'targets'],
  },
  'PATCH /locations/:locationId/posts/:postId': {
    method: 'patch',
    path: () => `/locations/${ids.locationA1}/posts/${randomUUID()}`,
    valid: () => ({ version: 1, caption: 'Legenda' }),
    strict: ['version', 'mediaAssetIds', 'targets'],
    literal: { caption: [[404, 'POST_NOT_FOUND']] },
    listFields: ['mediaAssetIds', 'targets'],
  },
  'POST /locations/:locationId/posts/:postId/approval': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/posts/${randomUUID()}/approval`,
    valid: () => ({ action: 'REQUEST_CHANGES', version: 1, comment: 'Ajuste' }),
    strict: ['action', 'version'],
    // O comentário é texto livre: chega ao domínio, que não acha o post (APR-06.2).
    literal: { comment: [[404, 'POST_NOT_FOUND']] },
  },
  'PUT /locations/:locationId/approval-mode': {
    method: 'put',
    path: () => `/locations/${ids.locationA1}/approval-mode`,
    valid: () => ({ mode: 'NONE' }),
    strict: ['mode'],
  },
  'POST /locations/:locationId/posts/:postId/schedule': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/posts/${randomUUID()}/schedule`,
    valid: () => ({ at: '2027-05-10T15:00:00Z' }),
    strict: ['at'],
  },
  // Spec 11: o nome é texto livre (chega ao domínio e cria a fila); booleanos aceitam `true`, fora daqui.
  'POST /locations/:locationId/queues': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/queues`,
    valid: () => ({ name: `Fila ${randomUUID()}`, slots: [{ weekday: 1, time: '09:00' }] }),
    strict: ['slots', 'minRepeatDays'],
    listFields: ['slots'],
  },
  'PATCH /locations/:locationId/queues/:queueId': {
    method: 'patch',
    path: () => `/locations/${ids.locationA1}/queues/${randomUUID()}`,
    valid: () => ({ recycle: true }),
    strict: ['slots', 'minRepeatDays'],
    literal: { name: [[404, 'QUEUE_NOT_FOUND']] },
    listFields: ['slots'],
  },
  'POST /locations/:locationId/queues/:queueId/items': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/queues/${randomUUID()}/items`,
    valid: () => ({ fromPostId: randomUUID() }),
    strict: ['fromPostId'],
  },
  'PUT /locations/:locationId/queues/:queueId/items/order': {
    method: 'put',
    path: () => `/locations/${ids.locationA1}/queues/${randomUUID()}/items/order`,
    valid: () => ({ itemIds: [randomUUID()] }),
    strict: ['itemIds'],
    listFields: ['itemIds'],
  },
  'PUT /locations/:locationId/queues/:queueId/items/:itemId': {
    method: 'put',
    path: () => `/locations/${ids.locationA1}/queues/${randomUUID()}/items/${randomUUID()}`,
    valid: () => ({ version: 1, caption: 'Legenda' }),
    strict: ['version', 'mediaAssetIds', 'targets'],
    literal: { caption: [[404, 'QUEUE_NOT_FOUND']] },
    listFields: ['mediaAssetIds', 'targets'],
  },
  // Spec 12: nomes acima de 40 caracteres e com byte nulo são recusados pelo schema (nada é criado).
  'POST /locations/:locationId/categories': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/categories`,
    valid: () => ({ name: 'Categoria', color: 'RED' }),
    strict: ['name', 'color'],
  },
  'PATCH /locations/:locationId/categories/:categoryId': {
    method: 'patch',
    path: () => `/locations/${ids.locationA1}/categories/${randomUUID()}`,
    valid: () => ({ color: 'RED' }),
    strict: ['color'],
    literal: { name: [[404, 'CATEGORY_NOT_FOUND']] },
  },
  'POST /locations/:locationId/tags': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/tags`,
    valid: () => ({ name: 'tag' }),
    strict: ['name'],
  },
  'POST /locations/:locationId/tags/resolve': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/tags/resolve`,
    valid: () => ({ names: ['tag'] }),
    strict: ['names'],
    listFields: ['names'],
  },
  'PATCH /locations/:locationId/tags/:tagId': {
    method: 'patch',
    path: () => `/locations/${ids.locationA1}/tags/${randomUUID()}`,
    valid: () => ({ name: 'tag' }),
    strict: [],
    literal: { name: [[404, 'TAG_NOT_FOUND']] },
  },
  // `categoryId` fica de fora: `null` (um dos tipos errados da suíte) é válido, "Sem categoria".
  'PUT /locations/:locationId/posts/:postId/labels': {
    method: 'put',
    path: () => `/locations/${ids.locationA1}/posts/${randomUUID()}/labels`,
    valid: () => ({ categoryId: null, tagIds: [] }),
    strict: ['tagIds'],
    listFields: ['tagIds'],
  },
  'PUT /locations/:locationId/queues/:queueId/items/:itemId/labels': {
    method: 'put',
    path: () => `/locations/${ids.locationA1}/queues/${randomUUID()}/items/${randomUUID()}/labels`,
    valid: () => ({ categoryId: null, tagIds: [] }),
    strict: ['tagIds'],
    listFields: ['tagIds'],
  },
  'PUT /locations/:locationId/series/:seriesId': {
    method: 'put',
    path: () => `/locations/${ids.locationA1}/series/${randomUUID()}`,
    valid: () => ({ fromPostId: randomUUID() }),
    strict: ['fromPostId'],
  },
  'POST /locations/:locationId/series/:seriesId/end': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/series/${randomUUID()}/end`,
    valid: () => ({ fromPostId: randomUUID() }),
    strict: ['fromPostId'],
  },
  'POST /locations/:locationId/posts/:postId/targets/:targetId/resolve': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/posts/${randomUUID()}/targets/${randomUUID()}/resolve`,
    valid: () => ({ action: 'CANCEL' }),
    strict: ['action'],
  },
  'POST /locations/:locationId/posts/bulk': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/posts/bulk`,
    valid: () => ({ action: 'SHIFT', postIds: [randomUUID()], amount: 1, unit: 'DAYS' }),
    strict: ['action', 'postIds', 'amount', 'unit'],
    listFields: ['postIds'],
  },
  'POST /locations/:locationId/imports/preview': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/imports/preview`,
    valid: () => ({ rows: [IMPORT_ROW] }),
    strict: ['rows'],
    listFields: ['rows'],
  },
  'POST /locations/:locationId/imports': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/imports`,
    valid: () => ({ fileName: 'pauta.csv', mode: 'DRAFTS', rows: [IMPORT_ROW] }),
    strict: ['mode', 'rows'],
    // O nome do arquivo é texto livre: chega ao domínio, que recusa a linha (conta inexistente).
    literal: { fileName: [[422, 'IMPORT_INVALID_ROWS']] },
    listFields: ['rows'],
  },
  'POST /locations/:locationId/social-oauth/start': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/social-oauth/start`,
    valid: () => ({ provider: 'META_FACEBOOK' }),
    strict: ['provider'],
  },
  'POST /locations/:locationId/connect-invites': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/connect-invites`,
    valid: () => ({ platforms: ['INSTAGRAM'], validityDays: 7 }),
    strict: ['platforms', 'validityDays'],
    // Lista de enum: `['a']` é do tipo certo e cai na validação do item (`platforms.0`).
    listFields: ['platforms'],
  },
  'POST /locations/:locationId/social-accounts/:accountId/reconnect': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/social-accounts/${randomUUID()}/reconnect`,
    valid: () => ({ provider: 'META_INSTAGRAM' }),
    strict: ['provider'],
  },
  // Spec 15: período da importação do histórico (3, 6, 12 ou 24).
  'POST /locations/:locationId/social-accounts/:accountId/history-imports': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/social-accounts/${randomUUID()}/history-imports`,
    valid: () => ({ months: 12 }),
    strict: ['months'],
  },
  'POST /locations/:locationId/history-imports': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/history-imports`,
    valid: () => ({ months: 12 }),
    strict: ['months'],
  },
  'POST /agency/history-imports': {
    method: 'post',
    path: () => '/agency/history-imports',
    valid: () => ({ months: 12 }),
    strict: ['months'],
  },
  'POST /locations/:locationId/social-grants/:grantId/confirm': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/social-grants/${randomUUID()}/confirm`,
    valid: () => ({ externalIds: ['fake-facebook'] }),
    strict: [],
    // Um id de conta bem formado chega ao serviço, e o grant sorteado não existe.
    literal: { externalIds: [[404, 'NOT_FOUND']] },
    listFields: ['externalIds'],
  },
  'PUT /locations/:locationId/report-settings': {
    method: 'put',
    path: () => `/locations/${ids.locationA1}/report-settings`,
    valid: () => ({ enabled: false, recipients: [] }),
    // `enabled` é booleano: `true` (da lista de tipos errados) é um valor válido, e a recusa com a
    // lista vazia aponta `recipients` (REL-04.1). O tipo do campo já é conferido pelo schema.
    strict: ['recipients'],
    listFields: ['recipients'],
  },
  // Spec 13: lista de metas (indicador em enum, alvo numérico) e ajustes dos alertas.
  'PUT /locations/:locationId/goals': {
    method: 'put',
    path: () => `/locations/${ids.locationA1}/goals`,
    valid: () => ({
      goals: [{ metric: 'POSTS', target: 8 }],
      alerts: {
        noPostsEnabled: true,
        noPostsDays: 5,
        engagementDropEnabled: true,
        engagementDropPct: 30,
        goalsBehindEnabled: true,
      },
    }),
    // `alerts` é um objeto aninhado: a recusa aponta o campo dentro dele (`alerts.noPostsDays`), só
    // booleanos e inteiros com faixa, que o schema estrito já confere.
    strict: ['goals'],
    listFields: ['goals'],
  },
  'POST /locations/:locationId/reports/monthly/send': {
    method: 'post',
    path: () => `/locations/${ids.locationA1}/reports/monthly/send`,
    valid: () => ({ month: '2026-11' }),
    strict: ['month'],
  },
  'PUT /me/notification-preferences': {
    method: 'put',
    path: () => '/me/notification-preferences',
    valid: () => ({ emailDisabled: [] }),
    strict: ['emailDisabled'],
    listFields: ['emailDisabled'],
  },
  'POST /connect-invites/inspect': {
    method: 'post',
    path: () => '/connect-invites/inspect',
    anonymous: true,
    valid: () => ({ token: CONNECT_TOKEN }),
    strict: ['token'],
  },
  'POST /connect-invites/oauth/start': {
    method: 'post',
    path: () => '/connect-invites/oauth/start',
    anonymous: true,
    valid: () => ({ token: CONNECT_TOKEN, provider: 'META_FACEBOOK' }),
    strict: ['token', 'provider'],
  },
  'POST /connect-invites/grants/:grantId/candidates': {
    method: 'post',
    path: () => `/connect-invites/grants/${randomUUID()}/candidates`,
    anonymous: true,
    valid: () => ({ token: CONNECT_TOKEN }),
    strict: ['token'],
  },
  'POST /connect-invites/grants/:grantId/confirm': {
    method: 'post',
    path: () => `/connect-invites/grants/${randomUUID()}/confirm`,
    anonymous: true,
    valid: () => ({ token: CONNECT_TOKEN, externalIds: ['fake-facebook'] }),
    strict: ['token'],
    literal: { externalIds: CONNECT_INVALID },
    listFields: ['externalIds'],
  },
};

describe('[FND-08.1] corpo', () => {
  it.each(Object.keys(BODIES))('[FND-08.1][FND-08.4] %s não deixa payload virar consulta', async (name) => {
    const { method, path, valid, anonymous, strict, literal = {}, listFields = [] } = BODIES[name]!;
    const fields = [...strict.map((f) => [f, [] as Outcome[]] as const), ...Object.entries(literal)];
    for (const [field, outcomes] of fields) {
      // Operador do Prisma no lugar do texto: o tipo errado é sempre recusado.
      const wrongTypes = listFields.includes(field)
        ? [{ not: null }, null, true]
        : [{ not: null }, ['a'], null, true];
      const strings =
        field === 'name' ? [...SQL_PAYLOADS.map((p) => `${p}${'x'.repeat(120)}`), NULL_BYTE] : PAYLOADS;
      for (const payload of strings) {
        const res = await send(method, path(), { anonymous, body: { ...valid(), [field]: payload } });
        expectRefused(res, `${name} ${field}=${JSON.stringify(payload)}`, outcomes, field);
      }
      for (const payload of wrongTypes) {
        const res = await send(method, path(), { anonymous, body: { ...valid(), [field]: payload } });
        expectRefused(res, `${name} ${field}=${JSON.stringify(payload)}`, [], field);
      }
    }
  });

  it.each(Object.keys(BODIES))('[FND-08.1] %s recusa chaves extras, inclusive __proto__', async (name) => {
    const { method, path, valid, anonymous } = BODIES[name]!;
    const base = JSON.stringify(valid()).slice(1, -1);
    const extras: Array<[key: string, json: string]> = [
      ['agencyId', '"agencyId":"x"'],
      ['__proto__', '"__proto__":{"agencyRole":"OWNER"}'],
      ['__proto__', '"__proto__":null'],
      ['constructor', '"constructor":{"prototype":{"polluted":1}}'],
      ['prototype', '"prototype":{}'],
    ];
    for (const [key, extra] of extras) {
      const res = await send(method, path(), { anonymous, body: `{${base},${extra}}` });
      expectRefused(res, `${name} ${extra}`, [], key);
    }
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  });

  it('[FND-08.4] corpo que não é objeto ou não é JSON → 400', async () => {
    for (const body of ["' OR 1=1 --", '[1]', '"texto"', '{']) {
      expectRefused(await send('post', '/locations', { body }), body);
    }
  });

  it('[FND-08.4] payload no cookie de refresh é só um token desconhecido', async () => {
    for (const payload of PAYLOADS) {
      const res = await send('post', '/auth/refresh', {
        anonymous: true,
        cookie: `refresh_token=${encodeURIComponent(payload)}`,
      });
      expect(res.status, JSON.stringify(payload)).toBe(401);
    }
  });
});

describe('[FND-08.4] texto livre é gravado como foi digitado', () => {
  const NAMES = [...SQL_PAYLOADS, '100% _ \\ literal', ...UNICODE_PAYLOADS];

  it('[FND-08.4] nome de sub-conta', async () => {
    for (const name of NAMES) {
      const res = await send('patch', `/locations/${ids.locationA1}`, { body: { name } });
      expect(res.status, `${name} ${JSON.stringify(res.body)}`).toBe(200);
      const row = await db.location.findUniqueOrThrow({ where: { id: ids.locationA1 } });
      expect(row.name).toBe(name);
    }
  });

  it('[FND-08.4] nome de usuário', async () => {
    const before = await db.user.findUniqueOrThrow({ where: { id: memberId } });
    for (const name of NAMES) {
      const res = await send('patch', `/users/${memberId}`, { body: { name } });
      expect(res.status, `${name} ${JSON.stringify(res.body)}`).toBe(200);
      expect((await db.user.findUniqueOrThrow({ where: { id: memberId } })).name).toBe(name);
    }
    await db.user.update({ where: { id: memberId }, data: { name: before.name } });
  });

  it('[FND-08.4] nome de arquivo', async () => {
    for (const fileName of ["' OR 1=1 --.jpg", "'; DROP TABLE users; --.jpg", '100%_.jpg']) {
      const res = await send('post', `/locations/${ids.locationA1}/assets/uploads`, {
        body: { fileName, mime: 'image/jpeg', sizeBytes: 1000 },
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const id = (res.body as { assetId: string }).assetId;
      expect((await db.asset.findUniqueOrThrow({ where: { id } })).fileName).toBe(fileName);
      await db.asset.delete({ where: { id } });
    }
  });
});

/**
 * Rotas que recebem parâmetros de terceiros e nunca respondem JSON: tudo o que não confere vira
 * o mesmo redirecionamento de erro, sem tocar no banco.
 */
const REDIRECT_ONLY = ['GET /oauth/:provider/callback'];

/**
 * Rotas com suíte de entrada própria, porque o corpo não é um schema da API: `POST /api/mcp` recebe
 * JSON-RPC, conferido pelo SDK, e os argumentos de cada ferramenta pelo zod estrito do shared, com
 * token do conector (`test/integration/mcp-tools.int-spec.ts`, MCP-03.5).
 */
const OWN_SUITE = ['POST /api/mcp'];

/**
 * Servidor de autorização do conector (spec 14, ADR-030): fora de /api/v1, corpos não estritos
 * (RFC 7591) e erros no formato do OAuth. O que chega é só texto comparado ou gravado como literal.
 */
const MCP_OAUTH_ROUTES = [
  'GET /api/mcp-oauth/authorize',
  'POST /api/mcp-oauth/register',
  'POST /api/mcp-oauth/token',
  'POST /api/mcp-oauth/revoke',
];
const isUnprefixed = (path: string) => path.startsWith('/api/') || path.startsWith('/.well-known/');

describe('[MCP-01.2][MCP-01.4] OAuth do conector', () => {
  const oauthErrors = new Set<string>(MCP_OAUTH_ERRORS);
  const raw = () => request(app.getHttpServer());
  const expectOAuthRefusal = (res: request.Response, context: string) => {
    expect([400, 401], `${context} → ${res.status} ${res.text.slice(0, 200)}`).toContain(res.status);
    expect(oauthErrors.has((res.body as { error?: string }).error ?? ''), context).toBe(true);
  };

  it('[MCP-01.4][FND-08.4] payload em qualquer campo do token e da revogação → erro OAuth, nunca 500', async () => {
    const forms: Array<[string, Record<string, string>]> = [
      [
        '/api/mcp-oauth/token',
        {
          grant_type: 'authorization_code',
          client_id: 'mcpc_x',
          code: 'c',
          code_verifier: 'v'.repeat(43),
          redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
        },
      ],
      ['/api/mcp-oauth/token', { grant_type: 'refresh_token', client_id: 'mcpc_x', refresh_token: 'r' }],
      ['/api/mcp-oauth/revoke', { token: 't', client_id: 'mcpc_x' }],
    ];
    for (const [path, form] of forms) {
      for (const field of Object.keys(form)) {
        for (const payload of PAYLOADS) {
          await redis.flushdb();
          const res = await raw()
            .post(path)
            .type('form')
            .send({ ...form, [field]: payload });
          // O cliente da suíte não existe: até a revogação responde `invalid_client`.
          expectOAuthRefusal(res, `${path} ${field}=${JSON.stringify(payload)}`);
        }
      }
      await redis.flushdb();
      const repeated = await raw().post(path).type('form').send('grant_type=a&grant_type=b&token=x&token=y');
      expectOAuthRefusal(repeated, `${path} chave repetida`);
    }
  });

  it('[MCP-01.2][FND-08.4] payload no registro → invalid_redirect_uri ou invalid_client_metadata', async () => {
    for (const payload of [...PAYLOADS, { not: null }, ['a'], null, true]) {
      for (const field of ['redirect_uris', 'token_endpoint_auth_method', 'grant_types', 'scope']) {
        await redis.flushdb();
        const res = await raw()
          .post('/api/mcp-oauth/register')
          .send({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], [field]: payload });
        expectOAuthRefusal(res, `register ${field}=${JSON.stringify(payload)}`);
      }
    }
    // O nome é texto livre: gravado saneado, nunca interpretado.
    await redis.flushdb();
    const named = await raw()
      .post('/api/mcp-oauth/register')
      .send({
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        client_name: "'; DROP TABLE users; --",
      });
    expect(named.status).toBe(201);
    expect(named.body.client_name).toBe("'; DROP TABLE users; --");
    await db.mcpClient.deleteMany({ where: { clientId: named.body.client_id as string } });
  });

  it('[MCP-01.4][FND-08.4] payload no authorize → página de erro, sem tocar no banco', async () => {
    for (const field of ['client_id', 'redirect_uri', 'state', 'code_challenge']) {
      for (const payload of PAYLOADS) {
        await redis.flushdb();
        const res = await raw()
          .get('/api/mcp-oauth/authorize')
          .query({ client_id: 'mcpc_x', [field]: payload });
        expect(res.status, `${field}=${JSON.stringify(payload)}`).toBe(400);
        expect(res.headers['content-type']).toMatch(/text\/html/);
      }
    }
    expect(await redis.keys('mcp:auth-request:*')).toEqual([]);
  });

  it('[FND-08.1] metadados recusam query', async () => {
    const paths = listRoutes(app)
      .filter((route) => route.path.startsWith('/.well-known/'))
      .map((route) => route.path);
    expect(paths.length).toBe(4);
    for (const path of paths) {
      await redis.flushdb();
      expectRefused(await raw().get(`${path}?extra=1`), path, [], 'extra');
    }
  });
});

describe('[CON-11.2] retorno do OAuth', () => {
  const callback = (provider: string, query: Record<string, string | string[]>) =>
    send('get', `/oauth/${provider}/callback`, { anonymous: true, query });
  const expectStateInvalid = (res: request.Response, context: string) => {
    expect(res.status, context).toBe(302);
    expect(res.headers.location, context).toMatch(/\/conexao\/retorno\?erro=OAUTH_STATE_INVALID$/);
  };

  it('[CON-11.2][FND-08.4] payload em qualquer parâmetro só redireciona com OAUTH_STATE_INVALID', async () => {
    const fields = ['code', 'state', 'scope', 'error', 'error_description'];
    for (const field of fields) {
      for (const payload of PAYLOADS) {
        expectStateInvalid(await callback('meta-facebook', { [field]: payload }), `${field}=${payload}`);
      }
    }
  });

  it('[CON-11.2][FND-08.4] rede da rota e chaves extras também', async () => {
    for (const provider of [...PAYLOADS, '__proto__', 'constructor'].map(encodeURIComponent)) {
      expectStateInvalid(await callback(provider, { code: 'c', state: 's' }), provider);
    }
    for (const query of ['where[agencyId]=x', 'state=a&state=b', '__proto__[polluted]=1', 'extra=1']) {
      const res = await send('get', `/oauth/meta-facebook/callback?${query}`, { anonymous: true });
      expectStateInvalid(res, query);
    }
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  });
});

describe('[FND-08.1] rota que não declara query ou corpo', () => {
  /** A rota com todos os ids válidos: a única coisa errada no pedido é a sobra. */
  const urlOf = (path: string) => {
    const values: Record<string, string> = {
      locationId: ids.locationA1,
      assetId: ids.assetA1,
      userId: memberId,
      id: memberId,
    };
    return path.replace(/:([^/]+)/g, (_match, name: string) => values[name]!);
  };
  const without = (input: 'query' | 'body') =>
    listRoutes(app)
      // As de fora de /api/v1 (spec 14) têm suíte própria acima.
      .filter((route) => !route.inputs.includes(input) && !isUnprefixed(route.path))
      .map((route) => ({
        name: `${route.method} ${route.path}`,
        method: route.method.toLowerCase() as Method,
        url: urlOf(route.path),
      }));

  it('[FND-08.1] recusa qualquer query', async () => {
    const routes = without('query');
    expect(routes.length).toBeGreaterThan(0);
    for (const { name, method, url } of routes) {
      for (const query of ['extra=1', '__proto__=1', "search=' OR 1=1 --"]) {
        const res = await send(method, `${url}?${query}`);
        expectRefused(res, `${name} ?${query}`, [], query.split('=')[0]);
      }
    }
  });

  it('[FND-08.1] recusa qualquer corpo com conteúdo', async () => {
    const routes = without('body');
    expect(routes.length).toBeGreaterThan(0);
    for (const { name, method, url } of routes) {
      for (const [field, body] of [
        ['extra', '{"extra":1}'],
        ['__proto__', '{"__proto__":{"agencyRole":"OWNER"}}'],
        ['', '["a"]'],
        ['', '[]'],
      ] as const) {
        expectRefused(await send(method, url, { body }), `${name} ${body}`, [], field);
      }
    }
  });

  it('[FND-08.1] recusa corpo que não é JSON', async () => {
    await redis.flushdb();
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .set('Content-Type', 'text/plain')
      .send("' OR 1=1 --");
    expectRefused(res, 'text/plain');
  });

  it('[FND-08.1] corpo vazio (`{}`) é o mesmo que corpo nenhum', async () => {
    for (const action of ['archive', 'unarchive']) {
      const res = await send('post', `/locations/${ids.locationA1}/${action}`, { body: {} });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
  });
});

describe('[FND-08] cobertura e integridade', () => {
  it('[FND-08.1] toda rota que recebe entrada está na suíte de injeção', () => {
    const covered = {
      param: new Set([
        ...ID_PARAMS.map((c) => c.route),
        ...LOCATION_ONLY.map(([m, t]) => `${m.toUpperCase()} /locations/:locationId${t}`),
        ...REDIRECT_ONLY,
      ]),
      query: new Set([...Object.keys(QUERY_FIELDS), ...REDIRECT_ONLY, ...MCP_OAUTH_ROUTES]),
      body: new Set([...Object.keys(BODIES), ...MCP_OAUTH_ROUTES, ...OWN_SUITE]),
    };
    const missing = listRoutes(app).flatMap((route) => {
      const name = `${route.method} ${route.path}`;
      return route.inputs.filter((input) => !covered[input].has(name)).map((input) => `${name} (${input})`);
    });
    expect(missing).toEqual([]);
  });

  // Último do arquivo: confere o banco depois de todos os ataques.
  it('[FND-08.4] depois da suíte, as tabelas continuam intactas', async () => {
    expect(await countTables()).toEqual(baseline);
    expect((await db.user.findMany({ select: { email: true } })).map((u) => u.email).sort()).toEqual(
      userEmails,
    );
  });
});
