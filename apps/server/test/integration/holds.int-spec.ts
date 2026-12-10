/** Retenção, nova tentativa manual e decisão sobre vencidos (spec 02, tarefa 9), com Postgres e RLS reais. */
import { randomUUID } from 'node:crypto';
import type { PostDetail, PostTargetStatus } from '@crmsociais/shared';
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createWorker } from '../../src/app/bootstrap';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import type { FakeSocialProvider } from '../../src/integrations/social/fake.provider';
import { SocialProviderRegistry } from '../../src/integrations/social/provider-registry';
import { ConnectionHealthService } from '../../src/modules/connections/health.service';
import { DispatchService } from '../../src/modules/posts/dispatch.service';
import { PostDispatcher } from '../../src/modules/posts/post-dispatcher';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET, testEnv } from '../test-api';

const PROVIDER_ENV = {
  META_APP_ID: '1234567890',
  META_APP_SECRET: 'segredo-do-app-meta-so-para-testes',
  META_FACEBOOK_CONFIG_ID: '1111',
  META_INSTAGRAM_CONFIG_ID: '2222',
  TIKTOK_CLIENT_KEY: 'tiktok-client-key',
  TIKTOK_CLIENT_SECRET: 'segredo-do-app-tiktok-so-para-testes',
};

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

let app: INestApplication;
let worker: INestApplicationContext;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let manager: string;
/** Página conectada pelo fluxo real (dá para reconectar); a outra conta é só do banco. */
let facebook: string;
let instagram: string;

/** O papel na sub-conta vem de `location_users` (MANAGER, ou EDITOR no teste de permissão). */
const bearer = () =>
  `Bearer ${new JwtService().sign(
    { sub: manager, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  )}`;

const api = () => request(app.getHttpServer());
const base = () => `/api/v1/locations/${ids.locationA1}`;

/** Volta da rede com o `state` da URL de consentimento; devolve os parâmetros do 302. */
async function callback(authorizeUrl: string) {
  const state = new URL(authorizeUrl).searchParams.get('state')!;
  const res = await api().get('/api/v1/oauth/meta-facebook/callback').query({ code: 'codigo', state });
  expect(res.status).toBe(302);
  return new URL(res.headers.location as string).searchParams;
}

async function connectFacebook(): Promise<string> {
  const started = await api()
    .post(`${base()}/social-oauth/start`)
    .set('Authorization', bearer())
    .send({ provider: 'META_FACEBOOK' });
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  const grant = (await callback(started.body.authorizeUrl as string)).get('grant')!;
  const res = await api()
    .post(`${base()}/social-grants/${grant}/confirm`)
    .set('Authorization', bearer())
    .send({ externalIds: ['fake-facebook'] });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return (res.body as Array<{ id: string }>)[0]!.id;
}

async function reconnectFacebook(): Promise<void> {
  const started = await api()
    .post(`${base()}/social-accounts/${facebook}/reconnect`)
    .set('Authorization', bearer())
    .send({});
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  await callback(started.body.authorizeUrl as string);
  expect((await db.socialAccount.findUniqueOrThrow({ where: { id: facebook } })).status).toBe('ACTIVE');
}

async function seedInstagram(): Promise<string> {
  const account = await db.socialAccount.create({
    data: {
      locationId: ids.locationA1,
      platform: 'INSTAGRAM',
      authProvider: 'META_FACEBOOK',
      type: 'INSTAGRAM_BUSINESS',
      externalId: randomUUID(),
      name: 'Conta Instagram',
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return account.id;
}

interface SeedTarget {
  account?: 'facebook' | 'instagram';
  status: PostTargetStatus;
  runAt?: Date | null;
  holdReason?: 'OVERDUE' | 'ACCOUNT_NEEDS_REAUTH' | 'ACCOUNT_DISCONNECTED';
  failureReason?: 'PLATFORM_UNAVAILABLE';
  attempt?: number;
  autoRetries?: number;
}

/** Post direto no banco: Facebook em texto, Instagram em foto (com a mídia). */
async function seedPost(targets: SeedTarget[], extra: { deleted?: boolean } = {}) {
  const post = await db.post.create({
    data: {
      locationId: ids.locationA1,
      caption: 'Legenda secreta do post',
      createdBy: manager,
      ...(extra.deleted && { deletedAt: new Date() }),
    },
  });
  if (targets.some((t) => t.account === 'instagram')) {
    await db.postMedia.create({
      data: { postId: post.id, locationId: ids.locationA1, assetId: ids.assetA1, position: 0 },
    });
  }
  const rows = [];
  for (const t of targets) {
    const ig = t.account === 'instagram';
    rows.push(
      await db.postTarget.create({
        data: {
          postId: post.id,
          locationId: ids.locationA1,
          accountId: ig ? instagram : facebook,
          platform: ig ? 'INSTAGRAM' : 'FACEBOOK',
          format: ig ? 'PHOTO' : 'TEXT',
          status: t.status,
          holdReason: t.holdReason,
          failureReason: t.failureReason,
          failureMessage: t.failureReason ? 'A rede ficou fora do ar' : undefined,
          attempt: t.attempt ?? 0,
          autoRetries: t.autoRetries ?? 0,
          runAt: t.runAt === undefined ? (t.status === 'DRAFT' ? null : new Date(Date.now() + DAY)) : t.runAt,
        },
      }),
    );
  }
  return { postId: post.id, targets: rows };
}

const target = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id } });
const logs = (action: string) =>
  db.auditLog.findMany({ where: { agencyId: ids.agencyA, action }, orderBy: { createdAt: 'asc' } });
const inA1 = <T>(fn: () => Promise<T>) =>
  runInTenant({ agencyId: ids.agencyA, locationId: ids.locationA1 }, fn);

const retry = (postId: string, targetId: string) =>
  api().post(`${base()}/posts/${postId}/targets/${targetId}/retry`).set('Authorization', bearer());
const resolve = (postId: string, targetId: string, body: object) =>
  api()
    .post(`${base()}/posts/${postId}/targets/${targetId}/resolve`)
    .set('Authorization', bearer())
    .send(body);

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  await redis.flushdb();
  app = await createTestApi(PROVIDER_ENV);
  await whenRedisReady(app.get(REDIS));
  Object.assign(process.env, testEnv(PROVIDER_ENV));
  worker = await createWorker();
  await whenRedisReady(worker.get(REDIS));
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await redis.flushdb();
  ids = await seedTenants(db);
  manager = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  await db.locationUser.updateMany({ where: { userId: manager }, data: { role: 'MANAGER' } });
  await db.asset.updateMany({ where: { id: ids.assetA1 }, data: { status: 'READY' } });
  (app.get(SocialProviderRegistry).get('META_FACEBOOK') as FakeSocialProvider).reset();
  facebook = await connectFacebook();
  instagram = await seedInstagram();
});

afterAll(async () => {
  await worker.close();
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[AGE-09] retenção dos posts de conta sem acesso', () => {
  it('[AGE-09.1][AGE-08.4] NEEDS_REAUTH retém SCHEDULED, QUEUED e RETRYING da conta, na mesma transação', async () => {
    const { postId, targets } = await seedPost([
      { status: 'SCHEDULED' },
      { account: 'instagram', status: 'SCHEDULED' },
    ]);
    const queued = await seedPost([{ status: 'QUEUED', attempt: 1, runAt: new Date() }]);
    const retrying = await seedPost([{ status: 'RETRYING', attempt: 1, autoRetries: 1 }]);
    const publishing = await seedPost([{ status: 'PUBLISHING', attempt: 1, runAt: new Date() }]);
    const draft = await seedPost([{ status: 'DRAFT' }]);

    const changed = await inA1(() =>
      worker.get(ConnectionHealthService).markNeedsReauth([facebook], 'TOKEN_REVOKED'),
    );
    expect(changed).toEqual([facebook]);

    for (const t of [targets[0]!, queued.targets[0]!, retrying.targets[0]!]) {
      expect(await target(t.id)).toMatchObject({
        status: 'ON_HOLD',
        holdReason: 'ACCOUNT_NEEDS_REAUTH',
        nextAttemptAt: null,
      });
    }
    // Outra conta, envio em curso e rascunho ficam como estavam.
    expect((await target(targets[1]!.id)).status).toBe('SCHEDULED');
    expect((await target(publishing.targets[0]!.id)).status).toBe('PUBLISHING');
    expect((await target(draft.targets[0]!.id)).status).toBe('DRAFT');
    expect((await db.post.findUniqueOrThrow({ where: { id: postId } })).status).toBe('ON_HOLD');

    const held = await logs('post_target.held');
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ userId: null, locationId: ids.locationA1 });
    expect(held[0]!.data).toMatchObject({ reason: 'ACCOUNT_NEEDS_REAUTH', accountIds: [facebook] });
    expect((held[0]!.data as { targetIds: string[] }).targetIds.sort()).toEqual(
      [targets[0]!.id, queued.targets[0]!.id, retrying.targets[0]!.id].sort(),
    );
    expect(JSON.stringify(held[0]!.data)).not.toContain('Legenda');
  });

  it('[AGE-09.1][AGE-09.2] desconectar retém com ACCOUNT_DISCONNECTED; conectar de novo libera os futuros', async () => {
    const { targets } = await seedPost([
      { status: 'SCHEDULED' },
      { account: 'instagram', status: 'SCHEDULED' },
    ]);

    const res = await api()
      .post(`${base()}/social-accounts/${facebook}/disconnect`)
      .set('Authorization', bearer());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await target(targets[0]!.id)).toMatchObject({
      status: 'ON_HOLD',
      holdReason: 'ACCOUNT_DISCONNECTED',
    });
    expect((await target(targets[1]!.id)).status).toBe('SCHEDULED');

    // CON-07.3: a conta desconectada volta pelo fluxo de conexão e reaproveita o registro.
    expect(await connectFacebook()).toBe(facebook);
    expect(await target(targets[0]!.id)).toMatchObject({ status: 'SCHEDULED', holdReason: null });
    const [released] = await logs('post_target.released');
    expect(released).toMatchObject({ userId: null, entityId: targets[0]!.id });
    expect(released!.data).toMatchObject({ targetIds: [targets[0]!.id], accountIds: [facebook] });
  });

  it('[AGE-09.2][AGE-09.3] reconectar devolve a SCHEDULED os futuros e deixa os vencidos OVERDUE', async () => {
    const future = await seedPost([{ status: 'SCHEDULED', runAt: new Date(Date.now() + DAY) }]);
    const past = await seedPost([{ status: 'SCHEDULED', runAt: new Date(Date.now() + DAY) }]);
    const already = await seedPost([
      { status: 'ON_HOLD', holdReason: 'OVERDUE', runAt: new Date(Date.now() - DAY) },
    ]);
    await inA1(() => worker.get(ConnectionHealthService).markNeedsReauth([facebook], 'PASSWORD_CHANGED'));
    // O horário passa enquanto a conta está sem acesso.
    await db.postTarget.update({
      where: { id: past.targets[0]!.id },
      data: { runAt: new Date(Date.now() - 5 * MINUTE) },
    });

    await reconnectFacebook();

    expect(await target(future.targets[0]!.id)).toMatchObject({ status: 'SCHEDULED', holdReason: null });
    expect(await target(past.targets[0]!.id)).toMatchObject({ status: 'ON_HOLD', holdReason: 'OVERDUE' });
    expect(await target(already.targets[0]!.id)).toMatchObject({ status: 'ON_HOLD', holdReason: 'OVERDUE' });
    expect((await logs('post_target.released'))[0]!.data).toMatchObject({
      targetIds: [future.targets[0]!.id],
    });
    const overdue = (await logs('post_target.held')).find(
      (l) => (l.data as { reason: string }).reason === 'OVERDUE',
    );
    expect(overdue!.data).toMatchObject({ targetIds: [past.targets[0]!.id] });
  });

  it('[AGE-09.5] a contagem do aviso de desconexão conta posts distintos agendados ou retidos', async () => {
    await seedPost([{ status: 'SCHEDULED' }]);
    await seedPost([
      { status: 'QUEUED', runAt: new Date() },
      { account: 'instagram', status: 'SCHEDULED' },
    ]);
    await seedPost([{ status: 'RETRYING' }]);
    await seedPost([{ status: 'ON_HOLD', holdReason: 'OVERDUE' }]);
    await seedPost([{ status: 'PUBLISHED' }]);
    await seedPost([{ status: 'FAILED', failureReason: 'PLATFORM_UNAVAILABLE' }]);
    await seedPost([{ status: 'CANCELED' }]);
    await seedPost([{ status: 'DRAFT' }]);
    await seedPost([{ account: 'instagram', status: 'SCHEDULED' }]);

    const res = await api()
      .get(`${base()}/social-accounts/${facebook}/disconnect-preview`)
      .set('Authorization', bearer());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ scheduledPostsCount: 4 });
  });
});

describe('[AGE-09.4] decisão sobre vencidos', () => {
  const overdue = () =>
    seedPost([{ status: 'ON_HOLD', holdReason: 'OVERDUE', runAt: new Date(Date.now() - DAY) }]);

  it('[AGE-09.4] publicar agora segue a Regra 2: SCHEDULED no instante do pedido e despacho imediato', async () => {
    const kick = vi.spyOn(app.get(PostDispatcher), 'kick').mockResolvedValue();
    const { postId, targets } = await overdue();
    const before = Date.now();

    const res = await resolve(postId, targets[0]!.id, { action: 'PUBLISH_NOW' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const t = (res.body as PostDetail).targets[0]!;
    expect(t.status).toBe('SCHEDULED');
    expect(new Date(t.runAt!).getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(await target(targets[0]!.id)).toMatchObject({ holdReason: null });
    expect(kick).toHaveBeenCalledWith(ids.locationA1, [targets[0]!.id]);
    const [log] = await logs('post_target.overdue_resolved');
    expect(log).toMatchObject({ userId: manager, entityId: targets[0]!.id });
    expect(log!.data).toMatchObject({ postId, action: 'PUBLISH_NOW' });
  });

  it('[AGE-09.4] reagendar usa o novo horário, com as regras de agendamento', async () => {
    const { postId, targets } = await overdue();
    const past = await resolve(postId, targets[0]!.id, { action: 'RESCHEDULE', at: '2020-01-01T10:00:00Z' });
    expect(past.status).toBe(422);
    expect(past.body.error.code).toBe('SCHEDULE_IN_PAST');
    expect((await target(targets[0]!.id)).status).toBe('ON_HOLD');

    const res = await resolve(postId, targets[0]!.id, {
      action: 'RESCHEDULE',
      at: '2027-05-10T12:00:42-03:00',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((res.body as PostDetail).targets[0]).toMatchObject({
      status: 'SCHEDULED',
      runAt: '2027-05-10T15:00:00.000Z',
    });
    const [log] = await logs('post_target.overdue_resolved');
    expect(log!.data).toMatchObject({ action: 'RESCHEDULE', at: '2027-05-10T15:00:00.000Z' });
  });

  it('[AGE-09.4] reagendar ou publicar com a conta sem acesso → ACCOUNT_NOT_ACTIVE', async () => {
    const { postId, targets } = await overdue();
    await db.socialAccount.update({ where: { id: facebook }, data: { status: 'NEEDS_REAUTH' } });
    const res = await resolve(postId, targets[0]!.id, { action: 'PUBLISH_NOW' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ACCOUNT_NOT_ACTIVE');
  });

  it('[AGE-09.4] cancelar encerra o destino', async () => {
    const { postId, targets } = await overdue();
    const res = await resolve(postId, targets[0]!.id, { action: 'CANCEL' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ status: 'CANCELED' });
    expect(await target(targets[0]!.id)).toMatchObject({ status: 'CANCELED', holdReason: null });
    expect((await logs('post_target.overdue_resolved'))[0]!.data).toMatchObject({ action: 'CANCEL' });
  });

  it('[AGE-09.4] destino fora de ON_HOLD/OVERDUE → POST_NOT_RETRYABLE, sem mudar nada', async () => {
    const { postId, targets } = await seedPost([
      { status: 'ON_HOLD', holdReason: 'ACCOUNT_NEEDS_REAUTH' },
      { account: 'instagram', status: 'SCHEDULED' },
    ]);
    for (const t of targets) {
      const res = await resolve(postId, t.id, { action: 'CANCEL' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('POST_NOT_RETRYABLE');
      expect((await target(t.id)).status).toBe(t.status);
    }
  });
});

describe('[AGE-08.5] nova tentativa manual', () => {
  const failed = () =>
    seedPost([
      {
        status: 'FAILED',
        failureReason: 'PLATFORM_UNAVAILABLE',
        attempt: 6,
        autoRetries: 5,
        runAt: new Date(Date.now() - DAY),
      },
    ]);

  it('[AGE-08.5] FAILED → SCHEDULED agora, tentativas zeradas, e a reserva usa attempt novo', async () => {
    const kick = vi.spyOn(app.get(PostDispatcher), 'kick').mockResolvedValue();
    const { postId, targets } = await failed();
    const id = targets[0]!.id;

    const res = await retry(postId, id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await target(id)).toMatchObject({
      status: 'SCHEDULED',
      autoRetries: 0,
      failureReason: null,
      failureMessage: null,
      attempt: 6,
    });
    expect(Math.abs((await target(id)).runAt!.getTime() - Date.now())).toBeLessThan(MINUTE);
    expect(kick).toHaveBeenCalledWith(ids.locationA1, [id]);

    expect(await inA1(() => app.get(DispatchService).reserve([id]))).toBe(1);
    expect((await target(id)).attempt).toBe(7);

    const [log] = await logs('post_target.retried');
    expect(log).toMatchObject({ userId: manager, entityId: id });
    expect(log!.data).toMatchObject({ postId, accountId: facebook, platform: 'FACEBOOK' });
  });

  it('[AGE-08.5] destino que não está FAILED → POST_NOT_RETRYABLE', async () => {
    const { postId, targets } = await seedPost([
      { status: 'SCHEDULED' },
      { account: 'instagram', status: 'PUBLISHED' },
    ]);
    for (const t of targets) {
      const res = await retry(postId, t.id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('POST_NOT_RETRYABLE');
      expect((await target(t.id)).status).toBe(t.status);
    }
  });

  it('[AGE-08.5][AGE-03.3] conta sem acesso → ACCOUNT_NOT_ACTIVE', async () => {
    const { postId, targets } = await failed();
    await db.socialAccount.update({ where: { id: facebook }, data: { status: 'NEEDS_REAUTH' } });
    const res = await retry(postId, targets[0]!.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ACCOUNT_NOT_ACTIVE');
    expect((await target(targets[0]!.id)).status).toBe('FAILED');
  });

  it('[AGE-08.5][AGE-03.5] EDITOR não tenta de novo nem decide sobre vencidos', async () => {
    await db.locationUser.updateMany({ where: { userId: manager }, data: { role: 'EDITOR' } });
    const { postId, targets } = await failed();
    expect((await retry(postId, targets[0]!.id)).status).toBe(403);
    expect((await resolve(postId, targets[0]!.id, { action: 'CANCEL' })).status).toBe(403);
  });

  it('[AGE-11.3] destino de outro post ou inexistente → 404 POST_NOT_FOUND', async () => {
    const a = await failed();
    const b = await failed();
    for (const targetId of [b.targets[0]!.id, randomUUID()]) {
      const res = await retry(a.postId, targetId);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('POST_NOT_FOUND');
    }
  });
});
