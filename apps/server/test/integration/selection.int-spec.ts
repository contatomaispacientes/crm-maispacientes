/** Seleção e confirmação das contas (spec 01, tarefa 7) com Postgres, Redis, RustFS e o adapter falso. */
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SocialAuthProvider } from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import type { FakeSocialProvider } from '../../src/integrations/social/fake.provider';
import { SocialProviderRegistry } from '../../src/integrations/social/provider-registry';
import { StorageAdapter } from '../../src/integrations/storage/storage.adapter';
import { SocialAuthProcessor } from '../../src/modules/connections/social-auth.processor';
import { AppPrismaService } from '../../src/prisma/app-prisma.service';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

const PROVIDER_ENV = {
  META_APP_ID: '1234567890',
  META_APP_SECRET: 'segredo-do-app-meta-so-para-testes',
  META_FACEBOOK_CONFIG_ID: '1111',
  META_INSTAGRAM_CONFIG_ID: '2222',
};
const PNG = Buffer.from('89504e470d0a1a0a-foto-de-mentira', 'utf8');

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let manager: string; // MANAGER só da A1
let owner: string; // OWNER da agência A
let pictures: Server;
let picturesUrl: string;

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

const SLUG = { META_FACEBOOK: 'meta-facebook', META_INSTAGRAM: 'meta-instagram' } as const;

/** Faz o fluxo real (início + retorno) e devolve o grant `PENDING`. */
async function pendingGrant(
  actor: Actor,
  provider: 'META_FACEBOOK' | 'META_INSTAGRAM' = 'META_FACEBOOK',
  locationId = ids.locationA1,
) {
  const started = await request(app.getHttpServer())
    .post(`/api/v1/locations/${locationId}/social-oauth/start`)
    .set('Authorization', bearer(actor))
    .send({ provider });
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  const state = new URL(started.body.authorizeUrl as string).searchParams.get('state')!;
  const res = await request(app.getHttpServer())
    .get(`/api/v1/oauth/${SLUG[provider]}/callback`)
    .query({ code: 'codigo', state });
  const grant = new URL(res.headers.location as string).searchParams.get('grant');
  expect(grant, res.headers.location).toBeTruthy();
  return grant!;
}

const url = (grantId: string, suffix: string, locationId = ids.locationA1) =>
  `/api/v1/locations/${locationId}/social-grants/${grantId}${suffix}`;

const candidatesOf = (actor: Actor, grantId: string, locationId = ids.locationA1) =>
  request(app.getHttpServer())
    .get(url(grantId, '/candidates', locationId))
    .set('Authorization', bearer(actor));

const confirm = (actor: Actor, grantId: string, externalIds: string[], locationId = ids.locationA1) =>
  request(app.getHttpServer())
    .post(url(grantId, '/confirm', locationId))
    .set('Authorization', bearer(actor))
    .send({ externalIds });

const accountsOf = (locationId: string) => db.socialAccount.findMany({ where: { locationId } });
const objectExists = async (key: string) =>
  (await fetch(`${inject('mediaPublicUrl')}/${key}`)).status === 200;

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  app = await createTestApi(PROVIDER_ENV);
  await whenRedisReady(app.get(REDIS));
  pictures = createServer((req, res) => {
    if (req.url === '/foto.png') res.writeHead(200, { 'Content-Type': 'image/png' }).end(PNG);
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => pictures.listen(0, '127.0.0.1', resolve));
  picturesUrl = `http://127.0.0.1:${(pictures.address() as AddressInfo).port}`;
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
  for (const provider of ['META_FACEBOOK', 'META_INSTAGRAM'] as const) fake(provider).reset();
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
  await new Promise((resolve) => pictures.close(resolve));
});

describe('[CON-01.2] lista de seleção', () => {
  it('[CON-01.2][CON-04.4] traz nome, tipo e foto do nosso storage, sem token', async () => {
    fake('META_FACEBOOK').candidates[0]!.pictureUrl = `${picturesUrl}/foto.png`;
    const grantId = await pendingGrant(asManager());
    const res = await candidatesOf(asManager(), grantId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.provider).toBe('META_FACEBOOK');
    expect(new Date(res.body.expiresAt as string).getTime()).toBeGreaterThan(Date.now() + 29 * 60_000);
    expect(res.body.candidates).toEqual([
      expect.objectContaining({
        externalId: 'fake-facebook',
        platform: 'FACEBOOK',
        type: 'FACEBOOK_PAGE',
        name: 'Conta FACEBOOK',
        availability: 'AVAILABLE',
        pictureUrl: `${inject('mediaPublicUrl')}/locations/${ids.locationA1}/oauth/${grantId}/0`,
      }),
      expect.objectContaining({ externalId: 'fake-instagram', pictureUrl: null, availability: 'AVAILABLE' }),
    ]);
    expect(JSON.stringify(res.body)).not.toMatch(/fake-page-token|fake-access-token/);
  });

  it('[CON-01.4] marca a que já está aqui e a não suportada, com o motivo', async () => {
    fake('META_FACEBOOK').candidates[1]!.ineligibleReason = 'Mude a conta para profissional';
    const first = await pendingGrant(asManager());
    expect((await confirm(asManager(), first, ['fake-facebook'])).status).toBe(201);
    const second = await pendingGrant(asManager());
    const res = await candidatesOf(asManager(), second);
    expect(res.body.candidates.map((c: { availability: string }) => c.availability)).toEqual([
      'CONNECTED_HERE',
      'NOT_SUPPORTED',
    ]);
    expect(res.body.candidates[1].reasonLabel).toBe('Mude a conta para profissional');
  });

  it('[CON-01.4][CON-03.3] conta de outra sub-conta aparece desabilitada, com o nome só para quem tem acesso', async () => {
    const elsewhere = await pendingGrant(asOwner(), 'META_FACEBOOK', ids.locationA2);
    expect((await confirm(asOwner(), elsewhere, ['fake-facebook'], ids.locationA2)).status).toBe(201);

    const forManager = await candidatesOf(asManager(), await pendingGrant(asManager()));
    expect(forManager.body.candidates[0]).toMatchObject({ availability: 'CONNECTED_ELSEWHERE' });
    expect(forManager.body.candidates[0]).not.toHaveProperty('elsewhereLocationName');
    expect(JSON.stringify(forManager.body)).not.toContain('Clínica A2');

    const forOwner = await candidatesOf(asOwner(), await pendingGrant(asOwner()));
    expect(forOwner.body.candidates[0]).toMatchObject({
      availability: 'CONNECTED_ELSEWHERE',
      elsewhereLocationName: 'Clínica A2',
    });
  });
});

describe('[CON-01.3] confirmação', () => {
  it('[CON-01.3][CON-11.5] cria as contas ACTIVE na sub-conta de origem; grant vira ACTIVE; tokens cifrados', async () => {
    const grantId = await pendingGrant(asManager());
    const res = await confirm(asManager(), grantId, ['fake-facebook', 'fake-instagram']);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toHaveLength(2);
    expect(res.body[0]).toMatchObject({
      platform: 'FACEBOOK',
      type: 'FACEBOOK_PAGE',
      authProvider: 'META_FACEBOOK',
      status: 'ACTIVE',
      statusReason: null,
      connectedBy: { kind: 'user', name: 'Editor A' },
      validity: { kind: 'auto' },
      needsAttention: false,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/fake-page-token|fake-access-token|Enc/);

    const accounts = await accountsOf(ids.locationA1);
    expect(accounts.map((a) => a.status)).toEqual(['ACTIVE', 'ACTIVE']);
    expect(accounts.every((a) => a.grantId === grantId && a.connectedByUserId === manager)).toBe(true);
    const page = accounts.find((a) => a.platform === 'FACEBOOK')!;
    expect(page.accessTokenEnc).toBeTruthy();
    expect(page.accessTokenEnc).not.toContain('fake-page-token');
    expect(await accountsOf(ids.locationA2)).toEqual([]);

    const grant = await db.socialGrant.findUniqueOrThrow({ where: { id: grantId } });
    expect(grant).toMatchObject({ status: 'ACTIVE', pendingCandidatesEnc: null, pendingExpiresAt: null });
    expect(await db.socialAccountClaim.count({ where: { agencyId: ids.agencyA } })).toBe(2);
  });

  it('[CON-13.1][CON-13.2] auditoria por conta, sem token', async () => {
    const grantId = await pendingGrant(asManager());
    await confirm(asManager(), grantId, ['fake-facebook']);
    const logs = await db.auditLog.findMany({
      where: { agencyId: ids.agencyA, action: 'social_account.connected' },
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ locationId: ids.locationA1, userId: manager, entity: 'social_account' });
    expect(logs[0]!.data).toMatchObject({
      platform: 'FACEBOOK',
      externalId: 'fake-facebook',
      authProvider: 'META_FACEBOOK',
      actor: 'user',
    });
    expect(JSON.stringify(logs[0]!.data)).not.toMatch(/fake-page-token|fake-access-token/);
  });

  it('[CON-04.4] a foto escolhida vai para a chave da conta; as temporárias somem', async () => {
    const meta = fake('META_FACEBOOK');
    meta.candidates[0]!.pictureUrl = `${picturesUrl}/foto.png`;
    meta.candidates[1]!.pictureUrl = `${picturesUrl}/foto.png`;
    const grantId = await pendingGrant(asManager());
    const temp = (n: number) => `locations/${ids.locationA1}/oauth/${grantId}/${n}`;
    expect(await objectExists(temp(0))).toBe(true);

    const res = await confirm(asManager(), grantId, ['fake-facebook']);
    const account = (await accountsOf(ids.locationA1))[0]!;
    const key = `locations/${ids.locationA1}/social-accounts/${account.id}/avatar`;
    expect(account.avatarKey).toBe(key);
    expect(res.body[0].avatarUrl).toBe(`${inject('mediaPublicUrl')}/${key}`);
    expect(await objectExists(key)).toBe(true);
    expect(await objectExists(temp(0))).toBe(false);
    expect(await objectExists(temp(1))).toBe(false);
  });

  it('[CON-04.4] o job avatar copia a foto temporária que a confirmação não conseguiu copiar', async () => {
    const grantId = await pendingGrant(asManager());
    const [account] = await (async () => {
      await confirm(asManager(), grantId, ['fake-facebook']);
      return accountsOf(ids.locationA1);
    })();
    const fromKey = `locations/${ids.locationA1}/oauth/${grantId}/0`;
    await app.get(StorageAdapter).put(fromKey, PNG, 'image/png');
    const processor = new SocialAuthProcessor(
      app.get(AppPrismaService),
      app.get(StorageAdapter),
      {} as never,
      {} as never,
    );
    await processor.process({
      name: 'avatar',
      data: { agencyId: ids.agencyA, locationId: ids.locationA1, accountId: account!.id, fromKey },
    } as never);
    const key = `locations/${ids.locationA1}/social-accounts/${account!.id}/avatar`;
    expect((await accountsOf(ids.locationA1))[0]!.avatarKey).toBe(key);
    expect(await objectExists(key)).toBe(true);
    expect(await objectExists(fromKey)).toBe(false);

    // Chave de outra sub-conta é recusada.
    await expect(
      processor.process({
        name: 'avatar',
        data: {
          agencyId: ids.agencyA,
          locationId: ids.locationA1,
          accountId: account!.id,
          fromKey: `locations/${ids.locationA2}/oauth/x/0`,
        },
      } as never),
    ).rejects.toThrow();
  });

  it('[CON-01.3] id fora dos candidatos → 400 e nada criado', async () => {
    const grantId = await pendingGrant(asManager());
    const res = await confirm(asManager(), grantId, ['fake-facebook', 'nao-existe']);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(await accountsOf(ids.locationA1)).toEqual([]);
    expect((await db.socialGrant.findUniqueOrThrow({ where: { id: grantId } })).status).toBe('PENDING');
  });

  it('[CON-02.4] conta não suportada → 422 ACCOUNT_TYPE_NOT_SUPPORTED com a instrução', async () => {
    fake('META_FACEBOOK').candidates[1]!.ineligibleReason = 'Mude a conta para profissional';
    const grantId = await pendingGrant(asManager());
    const res = await confirm(asManager(), grantId, ['fake-instagram']);
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({
      code: 'ACCOUNT_TYPE_NOT_SUPPORTED',
      message: 'Mude a conta para profissional',
    });
    expect(await accountsOf(ids.locationA1)).toEqual([]);
  });

  it('[CON-01.3] o mesmo grant não confirma duas vezes', async () => {
    const grantId = await pendingGrant(asManager());
    expect((await confirm(asManager(), grantId, ['fake-facebook'])).status).toBe(201);
    expect((await confirm(asManager(), grantId, ['fake-facebook'])).status).toBe(404);
  });

  it('[CON-01.4] conta já ativa aqui: escolher de novo atualiza o acesso, sem duplicar', async () => {
    const first = await pendingGrant(asManager());
    await confirm(asManager(), first, ['fake-facebook']);
    const [before] = await accountsOf(ids.locationA1);
    fake('META_FACEBOOK').candidates[0]!.name = 'Nome novo';
    const second = await pendingGrant(asManager());
    expect((await confirm(asManager(), second, ['fake-facebook'])).status).toBe(201);
    const after = await accountsOf(ids.locationA1);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: before!.id, name: 'Nome novo', noticeCycle: 0 });
    expect(
      await db.auditLog.count({ where: { agencyId: ids.agencyA, action: 'social_account.reconnected' } }),
    ).toBe(1);
  });

  it('[CON-01.4] conta NEEDS_REAUTH escolhida de novo volta a ACTIVE e rearma os avisos', async () => {
    const first = await pendingGrant(asManager());
    await confirm(asManager(), first, ['fake-facebook']);
    await db.socialAccount.updateMany({
      where: { locationId: ids.locationA1 },
      data: { status: 'NEEDS_REAUTH', statusReason: 'TOKEN_REVOKED' },
    });
    const second = await pendingGrant(asManager());
    await confirm(asManager(), second, ['fake-facebook']);
    expect((await accountsOf(ids.locationA1))[0]).toMatchObject({
      status: 'ACTIVE',
      statusReason: null,
      noticeCycle: 1,
    });
  });

  it('[CON-01.3] mesmo acesso, nova seleção: funde no grant ativo e apaga o pendente', async () => {
    const first = await pendingGrant(asManager());
    await confirm(asManager(), first, ['fake-facebook']);
    fake('META_FACEBOOK').grant.accessToken = 'token-renovado';
    const second = await pendingGrant(asManager());
    await confirm(asManager(), second, ['fake-instagram']);
    expect(await db.socialGrant.findUnique({ where: { id: second } })).toBeNull();
    const accounts = await accountsOf(ids.locationA1);
    expect(accounts).toHaveLength(2);
    expect(accounts.every((a) => a.grantId === first)).toBe(true);
    expect(
      (await db.socialGrant.findMany({ where: { locationId: ids.locationA1 } })).map((g) => g.id),
    ).toEqual([first]);
  });
});

describe('[CON-02.5] Instagram pelos dois caminhos', () => {
  it('[CON-02.5] a mesma conta vira um registro só, com o acesso do último caminho', async () => {
    const viaFacebook = await pendingGrant(asManager(), 'META_FACEBOOK');
    await confirm(asManager(), viaFacebook, ['fake-instagram']);
    const viaInstagram = await pendingGrant(asManager(), 'META_INSTAGRAM');
    expect((await confirm(asManager(), viaInstagram, ['fake-instagram'])).status).toBe(201);
    const accounts = await accountsOf(ids.locationA1);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      platform: 'INSTAGRAM',
      authProvider: 'META_INSTAGRAM',
      grantId: viaInstagram,
    });
    // O grant do Facebook ficou sem conta e sai.
    expect(await db.socialGrant.findUnique({ where: { id: viaFacebook } })).toBeNull();
    expect(await db.socialAccountClaim.count({ where: { agencyId: ids.agencyA } })).toBe(1);
  });
});

describe('[CON-03.1] uma conta externa, uma sub-conta', () => {
  it('[CON-03.2] conta de outra sub-conta → 409 sem o nome para quem não tem acesso, e nada é gravado', async () => {
    const elsewhere = await pendingGrant(asOwner(), 'META_FACEBOOK', ids.locationA2);
    await confirm(asOwner(), elsewhere, ['fake-facebook'], ids.locationA2);

    const grantId = await pendingGrant(asManager());
    const res = await confirm(asManager(), grantId, ['fake-instagram', 'fake-facebook']);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ACCOUNT_ALREADY_CONNECTED');
    expect(res.body.error.details).toEqual({ accounts: [{ externalId: 'fake-facebook' }] });
    expect(JSON.stringify(res.body)).not.toContain('Clínica A2');
    expect(await accountsOf(ids.locationA1)).toEqual([]);
    expect((await db.socialGrant.findUniqueOrThrow({ where: { id: grantId } })).status).toBe('PENDING');
  });

  it('[CON-03.3] quem tem acesso às duas sub-contas vê em qual a conta está', async () => {
    const elsewhere = await pendingGrant(asOwner(), 'META_FACEBOOK', ids.locationA2);
    await confirm(asOwner(), elsewhere, ['fake-facebook'], ids.locationA2);
    const grantId = await pendingGrant(asOwner());
    const res = await confirm(asOwner(), grantId, ['fake-facebook']);
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({
      accounts: [{ externalId: 'fake-facebook', locationName: 'Clínica A2' }],
    });
  });

  it('[CON-03.1] dois confirms concorrentes da mesma conta em sub-contas diferentes: um 201, um 409', async () => {
    const grantA1 = await pendingGrant(asOwner(), 'META_FACEBOOK', ids.locationA1);
    const grantA2 = await pendingGrant(asOwner(), 'META_FACEBOOK', ids.locationA2);
    const [one, two] = await Promise.all([
      confirm(asOwner(), grantA1, ['fake-facebook'], ids.locationA1),
      confirm(asOwner(), grantA2, ['fake-facebook'], ids.locationA2),
    ]);
    expect([one.status, two.status].sort()).toEqual([201, 409]);
    expect(await db.socialAccountClaim.count({ where: { agencyId: ids.agencyA } })).toBe(1);
    expect((await accountsOf(ids.locationA1)).length + (await accountsOf(ids.locationA2)).length).toBe(1);
  });

  it('[CON-07.3] DISCONNECTED reconectada na mesma sub-conta reaproveita o registro', async () => {
    const first = await pendingGrant(asManager());
    await confirm(asManager(), first, ['fake-facebook']);
    const [old] = await accountsOf(ids.locationA1);
    // Como a desconexão deixa (tarefa 9): sem grant, sem token e sem reivindicação.
    await db.socialAccountClaim.deleteMany({ where: { accountId: old!.id } });
    await db.socialAccount.update({
      where: { id: old!.id },
      data: { status: 'DISCONNECTED', grantId: null, accessTokenEnc: null, disconnectedAt: new Date() },
    });
    await db.socialGrant.deleteMany({ where: { locationId: ids.locationA1 } });

    const second = await pendingGrant(asManager());
    await confirm(asManager(), second, ['fake-facebook']);
    const accounts = await accountsOf(ids.locationA1);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      id: old!.id,
      status: 'ACTIVE',
      disconnectedAt: null,
      grantId: second,
      noticeCycle: 1,
    });
    const logs = await db.auditLog.findMany({
      where: { action: 'social_account.connected', entityId: old!.id },
    });
    expect(logs.some((l) => (l.data as { reused?: boolean }).reused === true)).toBe(true);
  });

  it('[CON-03.4] DISCONNECTED fica livre para outra sub-conta, e o histórico fica na antiga', async () => {
    const first = await pendingGrant(asOwner(), 'META_FACEBOOK', ids.locationA1);
    await confirm(asOwner(), first, ['fake-facebook'], ids.locationA1);
    const [old] = await accountsOf(ids.locationA1);
    await db.socialAccountClaim.deleteMany({ where: { accountId: old!.id } });
    await db.socialAccount.update({
      where: { id: old!.id },
      data: { status: 'DISCONNECTED', grantId: null, accessTokenEnc: null, disconnectedAt: new Date() },
    });
    await db.socialGrant.deleteMany({ where: { locationId: ids.locationA1 } });

    const second = await pendingGrant(asOwner(), 'META_FACEBOOK', ids.locationA2);
    const res = await confirm(asOwner(), second, ['fake-facebook'], ids.locationA2);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await accountsOf(ids.locationA2)).toHaveLength(1);
    expect((await db.socialAccount.findUniqueOrThrow({ where: { id: old!.id } })).status).toBe(
      'DISCONNECTED',
    );
  });
});

describe('[CON-01.8] seleção vencida', () => {
  it('[CON-01.8] depois de 30 min: 410 OAUTH_GRANT_EXPIRED, grant e fotos apagados', async () => {
    fake('META_FACEBOOK').candidates[0]!.pictureUrl = `${picturesUrl}/foto.png`;
    const grantId = await pendingGrant(asManager());
    const photo = `locations/${ids.locationA1}/oauth/${grantId}/0`;
    await db.socialGrant.update({
      where: { id: grantId },
      data: { pendingExpiresAt: new Date(Date.now() - 1000) },
    });

    const res = await confirm(asManager(), grantId, ['fake-facebook']);
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('OAUTH_GRANT_EXPIRED');
    expect(await db.socialGrant.findUnique({ where: { id: grantId } })).toBeNull();
    expect(await objectExists(photo)).toBe(false);
    expect(await accountsOf(ids.locationA1)).toEqual([]);
  });

  it('[CON-01.8] a lista de seleção também responde 410 e descarta', async () => {
    const grantId = await pendingGrant(asManager());
    await db.socialGrant.update({
      where: { id: grantId },
      data: { pendingExpiresAt: new Date(Date.now() - 1000) },
    });
    const res = await candidatesOf(asManager(), grantId);
    expect(res.status).toBe(410);
    expect(await db.socialGrant.findUnique({ where: { id: grantId } })).toBeNull();
  });
});

describe('[CON-11.3] quem confirma é quem iniciou; outra sub-conta é 404', () => {
  it('[CON-11.3] grant iniciado por outra pessoa → 404 nas três rotas, e o grant continua', async () => {
    const grantId = await pendingGrant(asOwner());
    const other = await candidatesOf(asManager(), grantId);
    const confirmed = await confirm(asManager(), grantId, ['fake-facebook']);
    const cancelled = await request(app.getHttpServer())
      .delete(url(grantId, ''))
      .set('Authorization', bearer(asManager()));
    for (const res of [other, confirmed, cancelled]) expect(res.status).toBe(404);
    expect((await db.socialGrant.findUniqueOrThrow({ where: { id: grantId } })).status).toBe('PENDING');
    expect(await accountsOf(ids.locationA1)).toEqual([]);
  });

  it('[CON-11.4] grant de uma sub-conta pela URL de outra → 404, até para o OWNER', async () => {
    const grantId = await pendingGrant(asOwner(), 'META_FACEBOOK', ids.locationA2);
    const viaA1 = await candidatesOf(asOwner(), grantId, ids.locationA1);
    const confirmedViaA1 = await confirm(asOwner(), grantId, ['fake-facebook'], ids.locationA1);
    const cancelledViaA1 = await request(app.getHttpServer())
      .delete(url(grantId, '', ids.locationA1))
      .set('Authorization', bearer(asOwner()));
    for (const res of [viaA1, confirmedViaA1, cancelledViaA1]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    }
    expect((await db.socialGrant.findUniqueOrThrow({ where: { id: grantId } })).status).toBe('PENDING');
  });

  it('[CON-11.4] grant inexistente → 404', async () => {
    expect((await candidatesOf(asManager(), randomUUID())).status).toBe(404);
  });
});

describe('[CON-01.5] cancelar a seleção', () => {
  it('[CON-01.5] DELETE apaga o grant e as fotos, sem criar conta', async () => {
    fake('META_FACEBOOK').candidates[0]!.pictureUrl = `${picturesUrl}/foto.png`;
    const grantId = await pendingGrant(asManager());
    const res = await request(app.getHttpServer())
      .delete(url(grantId, ''))
      .set('Authorization', bearer(asManager()));
    expect(res.status).toBe(204);
    expect(await db.socialGrant.findUnique({ where: { id: grantId } })).toBeNull();
    expect(await objectExists(`locations/${ids.locationA1}/oauth/${grantId}/0`)).toBe(false);
    expect(await accountsOf(ids.locationA1)).toEqual([]);
  });
});

describe('[CON-04.5] permissão', () => {
  it.each(['EDITOR', 'VIEWER'] as const)('[CON-04.5] %s recebe 403 nas três rotas', async (role) => {
    const grantId = await pendingGrant(asManager());
    await db.locationUser.updateMany({ where: { userId: manager }, data: { role } });
    const calls = [
      await candidatesOf(asManager(), grantId),
      await confirm(asManager(), grantId, ['fake-facebook']),
      await request(app.getHttpServer()).delete(url(grantId, '')).set('Authorization', bearer(asManager())),
    ];
    for (const res of calls) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
    expect((await db.socialGrant.findUniqueOrThrow({ where: { id: grantId } })).status).toBe('PENDING');
  });
});
