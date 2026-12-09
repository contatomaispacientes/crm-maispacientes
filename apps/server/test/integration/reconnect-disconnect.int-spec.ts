/** Reconexão e desconexão (spec 01, tarefa 9) com Postgres, Redis, RustFS e o adapter falso. */
import { randomUUID } from 'node:crypto';
import type { SocialAuthProvider } from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import type { FakeSocialProvider } from '../../src/integrations/social/fake.provider';
import { SocialProviderRegistry } from '../../src/integrations/social/provider-registry';
import { ProviderTemporaryError } from '../../src/integrations/social/social-provider';
import { ScheduledPostsCounter } from '../../src/modules/connections/scheduled-posts-counter';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

const PROVIDER_ENV = {
  META_APP_ID: '1234567890',
  META_APP_SECRET: 'segredo-do-app-meta-so-para-testes',
  META_FACEBOOK_CONFIG_ID: '1111',
  META_INSTAGRAM_CONFIG_ID: '2222',
  TIKTOK_CLIENT_KEY: 'tiktok-client-key',
  TIKTOK_CLIENT_SECRET: 'segredo-do-app-tiktok-so-para-testes',
};
const PROVIDERS = ['META_FACEBOOK', 'META_INSTAGRAM', 'TIKTOK'] as const;
type Provider = (typeof PROVIDERS)[number];
const SLUG: Record<Provider, string> = {
  META_FACEBOOK: 'meta-facebook',
  META_INSTAGRAM: 'meta-instagram',
  TIKTOK: 'tiktok',
};

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let manager: string; // MANAGER só da A1
let owner: string; // OWNER da agência A

interface Actor {
  id: string;
  role: 'MEMBER' | 'OWNER';
}
const asManager = (): Actor => ({ id: manager, role: 'MEMBER' });
const asOwner = (): Actor => ({ id: owner, role: 'OWNER' });

const fake = (provider: SocialAuthProvider) =>
  app.get(SocialProviderRegistry).get(provider) as FakeSocialProvider;

const bearer = (actor: Actor) =>
  `Bearer ${new JwtService().sign(
    { sub: actor.id, agencyId: ids.agencyA, agencyRole: actor.role, scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  )}`;

const api = () => request(app.getHttpServer());
const accountUrl = (accountId: string, suffix: string, locationId = ids.locationA1) =>
  `/api/v1/locations/${locationId}/social-accounts/${accountId}${suffix}`;

/** Volta da rede com o `state` da URL de consentimento; devolve os parâmetros do 302. */
async function callback(provider: Provider, authorizeUrl: string) {
  const state = new URL(authorizeUrl).searchParams.get('state')!;
  const res = await api().get(`/api/v1/oauth/${SLUG[provider]}/callback`).query({ code: 'codigo', state });
  expect(res.status).toBe(302);
  return new URL(res.headers.location as string).searchParams;
}

/** Conecta pelo fluxo real (início, retorno, confirmação) e devolve as contas criadas. */
async function connect(
  provider: Provider,
  externalIds: string[],
  actor = asManager(),
  locationId = ids.locationA1,
): Promise<string[]> {
  const started = await api()
    .post(`/api/v1/locations/${locationId}/social-oauth/start`)
    .set('Authorization', bearer(actor))
    .send({ provider });
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  const grant = (await callback(provider, started.body.authorizeUrl as string)).get('grant')!;
  const res = await api()
    .post(`/api/v1/locations/${locationId}/social-grants/${grant}/confirm`)
    .set('Authorization', bearer(actor))
    .send({ externalIds });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return (res.body as Array<{ id: string }>).map((a) => a.id);
}

const startReconnect = (
  accountId: string,
  body: object = {},
  actor = asManager(),
  locationId = ids.locationA1,
) =>
  api()
    .post(accountUrl(accountId, '/reconnect', locationId))
    .set('Authorization', bearer(actor))
    .send(body);

async function reconnect(provider: Provider, accountId: string, body: object = {}) {
  const started = await startReconnect(accountId, body);
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  return callback(provider, started.body.authorizeUrl as string);
}

const disconnect = (accountId: string, actor = asManager(), locationId = ids.locationA1) =>
  api()
    .post(accountUrl(accountId, '/disconnect', locationId))
    .set('Authorization', bearer(actor));

const preview = (accountId: string, actor = asManager(), locationId = ids.locationA1) =>
  api()
    .get(accountUrl(accountId, '/disconnect-preview', locationId))
    .set('Authorization', bearer(actor));

const auditOf = (accountId: string, action: string) =>
  db.auditLog.findMany({ where: { entityId: accountId, action }, orderBy: { createdAt: 'asc' } });

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  app = await createTestApi(PROVIDER_ENV);
  await whenRedisReady(app.get(REDIS));
});

beforeEach(async () => {
  await redis.flushdb();
  ids = await seedTenants(db);
  manager = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  await db.locationUser.updateMany({ where: { userId: manager }, data: { role: 'MANAGER' } });
  owner = (
    await db.user.create({
      data: {
        agencyId: ids.agencyA,
        name: 'Dona',
        email: `${randomUUID()}@teste.local`,
        agencyRole: 'OWNER',
      },
    })
  ).id;
  for (const provider of PROVIDERS) fake(provider).reset();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[CON-07] reconectar', () => {
  it('[CON-07.1] mesma conta → ACTIVE no mesmo registro, acesso novo e avisos rearmados', async () => {
    const [facebook] = await connect('META_FACEBOOK', ['fake-facebook']);
    await db.socialAccount.update({
      where: { id: facebook },
      data: { status: 'NEEDS_REAUTH', statusReason: 'PASSWORD_CHANGED' },
    });
    const before = await db.socialAccount.findUniqueOrThrow({ where: { id: facebook } });
    const grantBefore = await db.socialGrant.findUniqueOrThrow({ where: { id: before.grantId! } });
    fake('META_FACEBOOK').grant.accessToken = 'token-novo-do-login';

    const params = await reconnect('META_FACEBOOK', facebook!);
    expect(params.get('reconectada')).toBe(facebook);
    expect(params.get('erro')).toBeNull();

    const after = await db.socialAccount.findUniqueOrThrow({ where: { id: facebook } });
    expect(after).toMatchObject({ status: 'ACTIVE', statusReason: null, createdAt: before.createdAt });
    expect(after.noticeCycle).toBe(before.noticeCycle + 1);
    expect(await db.socialAccount.count({ where: { locationId: ids.locationA1 } })).toBe(1);
    // Um grant só: o novo foi fundido no ativo da mesma pessoa, e nada ficou pendente.
    const grants = await db.socialGrant.findMany({ where: { locationId: ids.locationA1 } });
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ id: after.grantId, status: 'ACTIVE' });
    expect(grants[0]!.accessTokenEnc).not.toBe(grantBefore.accessTokenEnc);
    expect(await auditOf(facebook!, 'social_account.reconnected')).toHaveLength(1);
  });

  it('[CON-07.2] outro login → RECONNECT_ACCOUNT_MISMATCH e a conta fica como estava', async () => {
    const [facebook] = await connect('META_FACEBOOK', ['fake-facebook']);
    await db.socialAccount.update({
      where: { id: facebook },
      data: { status: 'NEEDS_REAUTH', statusReason: 'TOKEN_REVOKED' },
    });
    const before = await db.socialAccount.findUniqueOrThrow({ where: { id: facebook } });
    const grantsBefore = await db.socialGrant.findMany({ where: { locationId: ids.locationA1 } });
    const provider = fake('META_FACEBOOK');
    provider.grant.externalUserId = 'outra-pessoa';
    provider.candidates = provider.candidates.map((c) => ({ ...c, externalId: `${c.externalId}-de-outro` }));

    const params = await reconnect('META_FACEBOOK', facebook!);
    expect(params.get('erro')).toBe('RECONNECT_ACCOUNT_MISMATCH');
    expect(params.get('reconectada')).toBeNull();
    expect(await db.socialAccount.findUniqueOrThrow({ where: { id: facebook } })).toEqual(before);
    expect(await db.socialGrant.findMany({ where: { locationId: ids.locationA1 } })).toEqual(grantsBefore);
    expect(await auditOf(facebook!, 'social_account.reconnected')).toHaveLength(0);
  });

  it('[CON-07.2] conta não elegível no login novo → NO_ELIGIBLE_ACCOUNTS, sem mudança', async () => {
    const [facebook] = await connect('META_FACEBOOK', ['fake-facebook']);
    const before = await db.socialAccount.findUniqueOrThrow({ where: { id: facebook } });
    fake('META_FACEBOOK').candidates[0]!.ineligibleReason = 'Você precisa poder publicar nesta Página';
    const params = await reconnect('META_FACEBOOK', facebook!);
    expect(params.get('erro')).toBe('NO_ELIGIBLE_ACCOUNTS');
    expect(await db.socialAccount.findUniqueOrThrow({ where: { id: facebook } })).toEqual(before);
  });

  it('[CON-07.3] conta DISCONNECTED reconectada reaproveita o registro e volta a reivindicar', async () => {
    const [facebook] = await connect('META_FACEBOOK', ['fake-facebook']);
    expect((await disconnect(facebook!)).status).toBe(200);
    const params = await reconnect('META_FACEBOOK', facebook!);
    expect(params.get('reconectada')).toBe(facebook);
    expect(await db.socialAccount.findUniqueOrThrow({ where: { id: facebook } })).toMatchObject({
      status: 'ACTIVE',
      disconnectedAt: null,
    });
    expect(await db.socialAccountClaim.findMany({ where: { accountId: facebook } })).toHaveLength(1);
  });

  it('[CON-07.3][CON-03.1] DISCONNECTED que outra sub-conta pegou → ACCOUNT_ALREADY_CONNECTED, sem estado parcial', async () => {
    const [facebook] = await connect('META_FACEBOOK', ['fake-facebook']);
    expect((await disconnect(facebook!)).status).toBe(200);
    await connect('META_FACEBOOK', ['fake-facebook'], asOwner(), ids.locationA2);

    const params = await reconnect('META_FACEBOOK', facebook!);
    expect(params.get('erro')).toBe('ACCOUNT_ALREADY_CONNECTED');
    expect(await db.socialAccount.findUniqueOrThrow({ where: { id: facebook } })).toMatchObject({
      status: 'DISCONNECTED',
      grantId: null,
    });
    expect(await db.socialGrant.count({ where: { locationId: ids.locationA1 } })).toBe(0);
  });

  it('[CON-07.1] o Instagram pode trocar de caminho; outra rede não escolhe provedor', async () => {
    const [facebook, instagram] = await connect('META_FACEBOOK', ['fake-facebook', 'fake-instagram']);
    const params = await reconnect('META_INSTAGRAM', instagram!, { provider: 'META_INSTAGRAM' });
    expect(params.get('reconectada')).toBe(instagram);
    expect(await db.socialAccount.findUniqueOrThrow({ where: { id: instagram } })).toMatchObject({
      authProvider: 'META_INSTAGRAM',
      status: 'ACTIVE',
    });

    const res = await startReconnect(facebook!, { provider: 'META_INSTAGRAM' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('[CON-07.1] sem provedor, vale o caminho da última conexão', async () => {
    const [instagram] = await connect('META_INSTAGRAM', ['fake-instagram']);
    const res = await startReconnect(instagram!);
    expect(res.status).toBe(200);
    const flowKeys = await redis.keys('oauth:flow:*');
    expect(flowKeys).toHaveLength(1);
    expect(JSON.parse((await redis.get(flowKeys[0]!))!)).toMatchObject({
      provider: 'META_INSTAGRAM',
      mode: 'reconnect',
      accountId: instagram,
    });
  });
});

describe('[CON-08] desconectar', () => {
  it('[CON-08.1] a confirmação mostra a contagem que vem da interface do motor', async () => {
    const [facebook] = await connect('META_FACEBOOK', ['fake-facebook']);
    const zero = await preview(facebook!);
    expect(zero.status).toBe(200);
    expect(zero.body).toEqual({ scheduledPostsCount: 0 });

    const counter = app.get(ScheduledPostsCounter);
    const spy = vi.spyOn(counter, 'countFor').mockResolvedValue(4);
    expect((await preview(facebook!)).body).toEqual({ scheduledPostsCount: 4 });
    expect(spy).toHaveBeenCalledWith(ids.locationA1, facebook);
  });

  it('[CON-08.2][CON-11.5] apaga tokens e reivindicação, mantém o registro; resposta sem token', async () => {
    const [facebook] = await connect('META_FACEBOOK', ['fake-facebook']);
    const before = await db.socialAccount.findUniqueOrThrow({ where: { id: facebook } });
    const res = await disconnect(facebook!);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ id: facebook, status: 'DISCONNECTED', validity: null });
    expect(JSON.stringify(res.body)).not.toMatch(/fake-page-token|fake-access-token|Enc/);

    const after = await db.socialAccount.findUniqueOrThrow({ where: { id: facebook } });
    expect(after).toMatchObject({
      status: 'DISCONNECTED',
      accessTokenEnc: null,
      grantId: null,
      statusReason: null,
      createdAt: before.createdAt,
      externalId: before.externalId,
    });
    expect(after.disconnectedAt).not.toBeNull();
    expect(await db.socialAccountClaim.count({ where: { accountId: facebook } })).toBe(0);
  });

  it('[CON-08.5] o grant só é apagado quando o último vínculo sai', async () => {
    const [facebook, instagram] = await connect('META_FACEBOOK', ['fake-facebook', 'fake-instagram']);
    const grantId = (await db.socialAccount.findUniqueOrThrow({ where: { id: facebook } })).grantId!;

    expect((await disconnect(facebook!)).status).toBe(200);
    expect(await db.socialGrant.count({ where: { id: grantId } })).toBe(1);
    expect((await auditOf(facebook!, 'social_account.disconnected'))[0]!.data).toMatchObject({
      platformRevoke: 'NOT_LAST',
    });

    expect((await disconnect(instagram!)).status).toBe(200);
    expect(await db.socialGrant.count({ where: { id: grantId } })).toBe(0);
  });

  it('[CON-08.2] revoga só onde o token é exclusivo da conta (TikTok), não na Meta', async () => {
    const [facebook] = await connect('META_FACEBOOK', ['fake-facebook']);
    expect((await disconnect(facebook!)).status).toBe(200);
    expect((await auditOf(facebook!, 'social_account.disconnected'))[0]!.data).toMatchObject({
      platformRevoke: 'NOT_SUPPORTED',
    });

    const [tiktok] = await connect('TIKTOK', ['fake-tiktok']);
    expect((await disconnect(tiktok!)).status).toBe(200);
    const revokes = fake('TIKTOK').calls.filter((c) => c.method === 'revoke');
    expect(revokes).toHaveLength(1);
    expect(revokes[0]!.input).toMatchObject({
      accessToken: 'fake-access-token',
      refreshToken: 'fake-refresh-token',
    });
    expect((await auditOf(tiktok!, 'social_account.disconnected'))[0]!.data).toMatchObject({
      platformRevoke: 'DONE',
    });
  });

  it('[CON-08.4] falha na revogação não impede a desconexão e fica registrada', async () => {
    const [tiktok] = await connect('TIKTOK', ['fake-tiktok']);
    fake('TIKTOK').failNext('revoke', new ProviderTemporaryError('SERVER_ERROR'));
    const res = await disconnect(tiktok!);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('DISCONNECTED');
    expect(await db.socialGrant.count({ where: { locationId: ids.locationA1 } })).toBe(0);
    expect((await auditOf(tiktok!, 'social_account.disconnected'))[0]!.data).toMatchObject({
      platformRevoke: 'FAILED',
    });
  });

  it('[CON-08.2] desconectar duas vezes é idempotente', async () => {
    const [facebook] = await connect('META_FACEBOOK', ['fake-facebook']);
    const first = await disconnect(facebook!);
    const second = await disconnect(facebook!);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(await auditOf(facebook!, 'social_account.disconnected')).toHaveLength(1);
  });

  it('[CON-13.1] a auditoria da desconexão traz rede, conta e autor, sem token', async () => {
    const [facebook] = await connect('META_FACEBOOK', ['fake-facebook']);
    await disconnect(facebook!);
    const [entry] = await auditOf(facebook!, 'social_account.disconnected');
    expect(entry).toMatchObject({ userId: manager, locationId: ids.locationA1 });
    expect(entry!.data).toMatchObject({
      platform: 'FACEBOOK',
      externalId: 'fake-facebook',
      authProvider: 'META_FACEBOOK',
      actor: 'user',
    });
    expect(JSON.stringify(entry!.data)).not.toMatch(/token/i);
  });

  it('[CON-08.3] conta desconectada sai da lista de ativas e o integration-status conta como DISCONNECTED', async () => {
    const [facebook] = await connect('META_FACEBOOK', ['fake-facebook']);
    await disconnect(facebook!);
    const res = await api()
      .get(`/api/v1/locations/${ids.locationA1}/integration-status`)
      .set('Authorization', bearer(asManager()));
    expect(res.body.counts).toEqual({ ACTIVE: 0, NEEDS_REAUTH: 0, DISCONNECTED: 1 });
  });
});

describe('[CON-11.4] conta de outra sub-conta pela URL da A1', () => {
  it('[CON-11.4] reconectar, prévia e desconectar respondem 404 sem tocar na conta', async () => {
    const [elsewhere] = await connect('META_FACEBOOK', ['fake-facebook'], asOwner(), ids.locationA2);
    const before = await db.socialAccount.findUniqueOrThrow({ where: { id: elsewhere } });
    for (const res of [
      await startReconnect(elsewhere!, {}, asOwner()),
      await preview(elsewhere!, asOwner()),
      await disconnect(elsewhere!, asOwner()),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    }
    expect(await db.socialAccount.findUniqueOrThrow({ where: { id: elsewhere } })).toEqual(before);
    expect(await redis.keys('oauth:flow:*')).toHaveLength(0);
  });

  it('[CON-04.5] EDITOR e VIEWER não reconectam nem desconectam', async () => {
    const [facebook] = await connect('META_FACEBOOK', ['fake-facebook']);
    await db.locationUser.updateMany({ where: { userId: manager }, data: { role: 'EDITOR' } });
    for (const res of [
      await startReconnect(facebook!),
      await preview(facebook!),
      await disconnect(facebook!),
    ]) {
      expect(res.status).toBe(403);
    }
  });
});
