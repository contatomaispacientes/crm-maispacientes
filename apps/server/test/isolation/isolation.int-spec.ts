/**
 * Suíte de isolamento (FND-06.1 a FND-06.3, FND-06.7): quem só tem a sub-conta A não lê nem
 * escreve nada da B, e um recurso da B pedido pela URL da A não existe.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { listRoutes } from '../routes';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';
import { ISOLATION_CASES, type IsolationCase } from './cases';

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;

interface Actor {
  id: string;
  agencyId: string;
  agencyRole: string;
}
let actors: Record<string, Actor>;
let userOfA2: string;
let userOfB1: string;
/** Um post (com um destino) em cada sub-conta. */
let posts: Record<string, string>;
/** Destino do post de cada sub-conta. */
let targets: Record<string, string>;

function send({ method, body }: IsolationCase, url: string, actor: Actor) {
  const token = new JwtService().sign(
    { sub: actor.id, agencyId: actor.agencyId, agencyRole: actor.agencyRole, scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
  const verb = method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
  const req = request(app.getHttpServer())[verb](`/api/v1${url}`).set('Authorization', `Bearer ${token}`);
  return body ? req.send(body) : req;
}

const fill = (path: string, params: Record<string, string>) =>
  path.replace(/:([^/]+)/g, (_match, name: string) => {
    const value = params[name];
    if (!value) throw new Error(`sem valor para :${name} em ${path}`);
    return value;
  });

/** Tudo da sub-conta, para conferir que nenhuma tentativa escreveu. */
const snapshot = async (locationId: string) => ({
  location: await db.location.findUnique({ where: { id: locationId } }),
  members: await db.locationUser.findMany({ where: { locationId }, orderBy: { userId: 'asc' } }),
  assets: await db.asset.findMany({ where: { locationId }, orderBy: { id: 'asc' } }),
  socialGrants: await db.socialGrant.findMany({ where: { locationId }, orderBy: { id: 'asc' } }),
  socialAccounts: await db.socialAccount.findMany({ where: { locationId }, orderBy: { id: 'asc' } }),
  connectInvites: await db.socialConnectInvite.findMany({ where: { locationId }, orderBy: { id: 'asc' } }),
  posts: await db.post.findMany({ where: { locationId }, orderBy: { id: 'asc' } }),
  postTargets: await db.postTarget.findMany({ where: { locationId }, orderBy: { id: 'asc' } }),
  postMedia: await db.postMedia.findMany({ where: { locationId }, orderBy: { postId: 'asc' } }),
  approvalLinks: await db.approvalLink.findMany({ where: { locationId }, orderBy: { id: 'asc' } }),
  queues: await db.contentQueue.findMany({ where: { locationId }, orderBy: { id: 'asc' } }),
  queueItems: await db.contentQueueItem.findMany({ where: { locationId }, orderBy: { id: 'asc' } }),
  categories: await db.postCategory.findMany({ where: { locationId }, orderBy: { id: 'asc' } }),
  tags: await db.postTag.findMany({ where: { locationId }, orderBy: { id: 'asc' } }),
  tagLinks: await db.postTagLink.findMany({ where: { locationId }, orderBy: { tagId: 'asc' } }),
  historyImports: await db.historyImport.findMany({ where: { locationId }, orderBy: { id: 'asc' } }),
  oauthFlows: await redis.keys('oauth:flow:*'),
});

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
});

beforeEach(async () => {
  await redis.flushdb();
  // A1 e A2 são da agência A; B1 é de outra agência. Ids novos a cada teste.
  ids = await seedTenants(db);
  const memberOf = async (locationId: string) =>
    (await db.locationUser.findFirstOrThrow({ where: { locationId } })).userId;
  const newUser = async (agencyId: string, agencyRole: 'OWNER' | 'MEMBER') =>
    db.user.create({
      data: { agencyId, agencyRole, name: 'Pessoa', email: `${randomUUID()}@teste.local` },
    });

  const editorA1 = await memberOf(ids.locationA1);
  userOfB1 = await memberOf(ids.locationB1);
  userOfA2 = (await newUser(ids.agencyA, 'MEMBER')).id;
  await db.locationUser.create({
    data: { locationId: ids.locationA2, agencyId: ids.agencyA, userId: userOfA2, role: 'EDITOR' },
  });
  // MANAGER em A1: tem toda permissão de sub-conta que um MEMBER pode ter.
  await db.locationUser.updateMany({ where: { userId: editorA1 }, data: { role: 'MANAGER' } });
  posts = {};
  targets = {};
  for (const [locationId, userId] of [
    [ids.locationA1, editorA1],
    [ids.locationA2, userOfA2],
    [ids.locationB1, userOfB1],
  ] as const) {
    const account = await db.socialAccount.create({
      data: {
        locationId,
        platform: 'FACEBOOK',
        authProvider: 'META_FACEBOOK',
        type: 'FACEBOOK_PAGE',
        externalId: randomUUID(),
        name: 'Página',
        status: 'ACTIVE',
        statusChangedAt: new Date(),
        connectedAt: new Date(),
      },
    });
    const post = await db.post.create({ data: { locationId, caption: 'Legenda', createdBy: userId } });
    const target = await db.postTarget.create({
      data: { postId: post.id, locationId, accountId: account.id, platform: 'FACEBOOK', format: 'TEXT' },
    });
    posts[locationId] = post.id;
    targets[locationId] = target.id;
  }
  const ownerA = await newUser(ids.agencyA, 'OWNER');
  actors = {
    'MANAGER de A1': { id: editorA1, agencyId: ids.agencyA, agencyRole: 'MEMBER' },
    'OWNER da agência A': { id: ownerA.id, agencyId: ids.agencyA, agencyRole: 'OWNER' },
  };
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[FND-06.7] isolamento entre sub-contas', () => {
  it('[FND-06.7] toda rota de sub-conta tem caso de isolamento', () => {
    const registered = listRoutes(app)
      .filter((route) => route.path.includes(':locationId'))
      .map((route) => `${route.method} ${route.path}`);
    expect(registered.sort()).toEqual(ISOLATION_CASES.map((c) => `${c.method} ${c.path}`).sort());
  });

  it('[FND-06.1] não existe rota de sub-conta que receba a sub-conta com outro nome', () => {
    const paths = listRoutes(app)
      .map((route) => route.path)
      .filter((path) => path.startsWith('/locations/'));
    for (const path of paths) expect(path).toMatch(/^\/locations\/:locationId(\/|$)/);
  });

  describe.each(ISOLATION_CASES)('$method $path', (testCase) => {
    it('[FND-06.2][FND-06.7] quem só alcança A1 recebe 404 na A2 e na sub-conta de outra agência', async () => {
      for (const [locationId, userId, assetId] of [
        [ids.locationA2, userOfA2, ids.assetA2],
        [ids.locationB1, userOfB1, ids.assetB1],
      ] as const) {
        const before = await snapshot(locationId);
        const url = fill(testCase.path, {
          locationId,
          userId,
          assetId,
          grantId: randomUUID(),
          accountId: randomUUID(),
          inviteId: randomUUID(),
          importId: randomUUID(),
          seriesId: randomUUID(),
          queueId: randomUUID(),
          itemId: randomUUID(),
          linkId: randomUUID(),
          categoryId: randomUUID(),
          tagId: randomUUID(),
          postId: posts[locationId]!,
          targetId: targets[locationId]!,
        });
        const res = await send(testCase, url, actors['MANAGER de A1']!);
        expect(res.status, url).toBe(404);
        expect(res.body.error.code).toBe('LOCATION_NOT_FOUND');
        expect(await snapshot(locationId)).toEqual(before);
      }
    });

    it('[FND-06.2][FND-06.7] OWNER de outra agência recebe 404', async () => {
      const before = await snapshot(ids.locationB1);
      const url = fill(testCase.path, {
        locationId: ids.locationB1,
        userId: userOfB1,
        assetId: ids.assetB1,
        grantId: randomUUID(),
        accountId: randomUUID(),
        inviteId: randomUUID(),
        importId: randomUUID(),
        seriesId: randomUUID(),
        queueId: randomUUID(),
        itemId: randomUUID(),
        linkId: randomUUID(),
        categoryId: randomUUID(),
        tagId: randomUUID(),
        postId: posts[ids.locationB1]!,
        targetId: targets[ids.locationB1]!,
      });
      const res = await send(testCase, url, actors['OWNER da agência A']!);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('LOCATION_NOT_FOUND');
      expect(await snapshot(ids.locationB1)).toEqual(before);
    });
  });

  /** Rotas com um segundo id: o recurso de outra sub-conta pedido pela URL de uma que se alcança. */
  describe('[FND-06.3] recurso de fora pela URL de uma sub-conta acessível', () => {
    it('[FND-06.3] remover pela A1 o vínculo que é da A2 → 404, e o vínculo continua', async () => {
      const res = await send(
        { method: 'DELETE', path: '' },
        `/locations/${ids.locationA1}/members/${userOfA2}`,
        actors['OWNER da agência A']!,
      );
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
      expect(await db.locationUser.count({ where: { userId: userOfA2 } })).toBe(1);
    });

    it.each(['PUT', 'DELETE'] as const)(
      '[FND-06.3] %s de usuário de outra agência na A1 → 404, sem tocar nele',
      async (method) => {
        const before = await db.locationUser.findMany({ where: { userId: userOfB1 } });
        const res = await send(
          { method, path: '', body: method === 'PUT' ? { role: 'MANAGER' } : undefined },
          `/locations/${ids.locationA1}/members/${userOfB1}`,
          actors['OWNER da agência A']!,
        );
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe('NOT_FOUND');
        expect(await db.locationUser.findMany({ where: { userId: userOfB1 } })).toEqual(before);
      },
    );

    it.each(ISOLATION_CASES.filter((c) => c.path.includes(':assetId')))(
      '[FND-06.3] $method $path com asset de outra sub-conta pela URL da A1 → 404',
      async (testCase) => {
        for (const [locationId, assetId] of [
          [ids.locationA2, ids.assetA2],
          [ids.locationB1, ids.assetB1],
        ] as const) {
          const before = await snapshot(locationId);
          const url = fill(testCase.path, { locationId: ids.locationA1, assetId });
          const res = await send(testCase, url, actors['OWNER da agência A']!);
          expect(res.status, url).toBe(404);
          expect(res.body.error.code).toBe('NOT_FOUND');
          expect(await snapshot(locationId)).toEqual(before);
        }
      },
    );

    it.each(ISOLATION_CASES.filter((c) => c.path.includes(':postId')))(
      '[AGE-11.3] $method $path com post de outra sub-conta pela URL da A1 → 404 POST_NOT_FOUND',
      async (testCase) => {
        for (const locationId of [ids.locationA2, ids.locationB1]) {
          const before = await snapshot(locationId);
          const url = fill(testCase.path, {
            locationId: ids.locationA1,
            postId: posts[locationId]!,
            targetId: targets[locationId]!,
          });
          const res = await send(testCase, url, actors['OWNER da agência A']!);
          expect(res.status, url).toBe(404);
          expect(res.body.error.code).toBe('POST_NOT_FOUND');
          expect(await snapshot(locationId)).toEqual(before);
        }
      },
    );

    it.each(['SHIFT', 'CANCEL', 'DELETE'] as const)(
      '[CMP-10.4][CMP-NF4] ação em massa %s pela A1 com posts de outra sub-conta → POST_NOT_FOUND na linha',
      async (action) => {
        const others = [posts[ids.locationA2]!, posts[ids.locationB1]!];
        const before = [await snapshot(ids.locationA2), await snapshot(ids.locationB1)];
        const body = {
          action,
          postIds: others,
          ...(action === 'SHIFT' && { amount: 1, unit: 'DAYS' }),
        };
        const res = await send(
          { method: 'POST', path: '', body },
          `/locations/${ids.locationA1}/posts/bulk`,
          actors['OWNER da agência A']!,
        );
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ total: 2, succeeded: 0 });
        expect(res.body.failed).toEqual(
          others.map((postId) =>
            expect.objectContaining({ postId, code: 'POST_NOT_FOUND', captionPreview: '' }),
          ),
        );
        expect([await snapshot(ids.locationA2), await snapshot(ids.locationB1)]).toEqual(before);
      },
    );

    it('[AGE-11.1] a lista de posts da A1 não traz post de outra sub-conta', async () => {
      const res = await send(
        { method: 'GET', path: '' },
        `/locations/${ids.locationA1}/posts`,
        actors['OWNER da agência A']!,
      );
      expect((res.body.items as Array<{ id: string }>).map((p) => p.id)).toEqual([posts[ids.locationA1]]);
    });

    it('[FND-06.3] a lista de mídia da A1 não traz arquivo de outra sub-conta', async () => {
      await db.asset.updateMany({
        where: { id: { in: [ids.assetA1, ids.assetA2, ids.assetB1] } },
        data: { status: 'READY' },
      });
      const res = await send(
        { method: 'GET', path: '' },
        `/locations/${ids.locationA1}/assets`,
        actors['MANAGER de A1']!,
      );
      expect((res.body.items as Array<{ id: string }>).map((a) => a.id)).toEqual([ids.assetA1]);
    });

    it('[FND-06.3] a lista de membros da A1 não traz ninguém de fora dela', async () => {
      const res = await send(
        { method: 'GET', path: '' },
        `/locations/${ids.locationA1}/members`,
        actors['MANAGER de A1']!,
      );
      expect((res.body as Array<{ userId: string }>).map((m) => m.userId)).toEqual([
        actors['MANAGER de A1']!.id,
      ]);
    });
  });

  /** Spec 14 (MCP-05.4): as conexões do Claude são da agência; a outra não vê nem revoga. */
  describe('[MCP-05.4] conexões do Claude entre agências', () => {
    it('[MCP-05.4][MCP-01.7] OWNER da agência A não lista nem revoga a conexão da B', async () => {
      const ownerB = await db.user.create({
        data: {
          agencyId: ids.agencyB,
          agencyRole: 'OWNER',
          name: 'Dona B',
          email: `${randomUUID()}@teste.local`,
        },
      });
      const client = await db.mcpClient.create({
        data: {
          clientId: `mcpc_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
          clientName: 'Claude',
          redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
          tokenEndpointAuthMethod: 'none',
        },
      });
      const authorization = await db.mcpAuthorization.create({
        data: { agencyId: ids.agencyB, userId: ownerB.id, clientId: client.id },
      });
      const owner = actors['OWNER da agência A']!;

      const list = await send({ method: 'GET', path: '' }, '/mcp-authorizations', owner);
      expect(list.status).toBe(200);
      expect(list.body.items).toEqual([]);

      const del = await send(
        { method: 'DELETE', path: '' },
        `/mcp-authorizations/${authorization.id}`,
        owner,
      );
      expect(del.status).toBe(404);
      expect(del.body.error.code).toBe('MCP_AUTHORIZATION_NOT_FOUND');
      expect(
        (await db.mcpAuthorization.findUniqueOrThrow({ where: { id: authorization.id } })).revokedAt,
      ).toBeNull();
    });
  });
});
