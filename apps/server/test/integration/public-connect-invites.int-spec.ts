/** Rotas públicas do convite (spec 01, tarefa 13) com Postgres, Redis, RustFS e o adapter falso. */
import { randomUUID } from 'node:crypto';
import { RATE_LIMITS, type SocialAuthProvider, type SocialPlatform } from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import { type INestApplication, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Queue } from 'bullmq';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { Env } from '../../src/config/env';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import type { MailAdapter, MailMessage } from '../../src/integrations/mail/mail.adapter';
import type { FakeSocialProvider } from '../../src/integrations/social/fake.provider';
import { SocialProviderRegistry } from '../../src/integrations/social/provider-registry';
import { buildInviteToken, parseInviteToken } from '../../src/modules/connections/connect-invite-token';
import { InviteConnectedMailer } from '../../src/modules/connections/invite-connected.mailer';
import { NotificationsService } from '../../src/modules/notifications/notifications.service';
import { SelectionService } from '../../src/modules/connections/selection.service';
import {
  INVITE_ACCOUNTS_CONNECTED_JOB,
  type InviteAccountsConnectedJob,
  MAIL_QUEUE,
} from '../../src/modules/users/mail-queue';
import { RecipientsService } from '../../src/modules/users/recipients.service';
import { AppPrismaService } from '../../src/prisma/app-prisma.service';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_APP_URL, TEST_JWT_SECRET } from '../test-api';

/** Só a Meta configurada: TikTok e Google ficam "não configurados". */
const PROVIDER_ENV = {
  META_APP_ID: '1234567890',
  META_APP_SECRET: 'segredo-do-app-meta-so-para-testes',
  META_FACEBOOK_CONFIG_ID: '1111',
  META_INSTAGRAM_CONFIG_ID: '2222',
};
const DAY = 86_400_000;
const SLUG = { META_FACEBOOK: 'meta-facebook', META_INSTAGRAM: 'meta-instagram' } as const;
const CODE = 'codigo-de-autorizacao-secreto-123';

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let manager: string; // MANAGER só da A1
let owner: string; // OWNER da agência A, cria os convites das outras sub-contas

const http = () => request(app.getHttpServer());
const fake = (provider: SocialAuthProvider) =>
  app.get(SocialProviderRegistry).get(provider) as FakeSocialProvider;
const mailQueue = () => app.get<Queue>(getQueueToken(MAIL_QUEUE));

/** Convite criado pela rota autenticada: devolve o token do link e o id. */
async function createInvite(platforms: SocialPlatform[], locationId = ids.locationA1) {
  const [sub, agencyRole] = locationId === ids.locationA1 ? [manager, 'MEMBER'] : [owner, 'OWNER'];
  const res = await http()
    .post(`/api/v1/locations/${locationId}/connect-invites`)
    .set(
      'Authorization',
      `Bearer ${new JwtService().sign(
        { sub, agencyId: ids.agencyA, agencyRole, scope: 'full' },
        { secret: TEST_JWT_SECRET, expiresIn: 900 },
      )}`,
    )
    .send({ platforms, validityDays: 7 });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const token = (res.body.url as string).split('#token=')[1]!;
  return { token, id: res.body.invite.id as string };
}

const pub = {
  inspect: (token: string) => http().post('/api/v1/connect-invites/inspect').send({ token }),
  start: (token: string, provider: SocialAuthProvider) =>
    http().post('/api/v1/connect-invites/oauth/start').send({ token, provider }),
  candidates: (token: string, grantId: string) =>
    http().post(`/api/v1/connect-invites/grants/${grantId}/candidates`).send({ token }),
  confirm: (token: string, grantId: string, externalIds: string[]) =>
    http().post(`/api/v1/connect-invites/grants/${grantId}/confirm`).send({ token, externalIds }),
};

/** Início pelo convite + retorno da rede: devolve o grant `PENDING` e o `state` usado. */
async function inviteGrant(token: string, provider: 'META_FACEBOOK' | 'META_INSTAGRAM' = 'META_FACEBOOK') {
  const started = await pub.start(token, provider);
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  const state = new URL(started.body.authorizeUrl as string).searchParams.get('state')!;
  const res = await http().get(`/api/v1/oauth/${SLUG[provider]}/callback`).query({ code: CODE, state });
  const grantId = new URL(res.headers.location as string).searchParams.get('grant');
  expect(grantId, res.headers.location).toBeTruthy();
  return { grantId: grantId!, state };
}

const expectInvalid = (res: request.Response, context = '') => {
  expect(res.status, `${context} ${JSON.stringify(res.body)}`).toBe(400);
  expect(res.body.error.code).toBe('INVITE_INVALID');
  expect(res.body.error.message).toBe('Este link não é válido. Peça um novo link à agência.');
};

const inviteJobs = async () =>
  (await mailQueue().getJobs(['waiting', 'delayed', 'active', 'completed', 'failed'])).filter(
    (job) => job.name === INVITE_ACCOUNTS_CONNECTED_JOB,
  );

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
        agencyRole: 'OWNER',
        name: 'Dona',
        email: `${randomUUID()}@teste.local`,
        passwordHash: 'hash',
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
});

describe('[CON-10.1] inspect', () => {
  it('[CON-10.1][CON-10.3] mostra só agência, cliente, redes, provedores, capacidades e validade', async () => {
    const { token } = await createInvite(['INSTAGRAM', 'FACEBOOK']);
    const res = await pub.inspect(token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const location = await db.location.findUniqueOrThrow({
      where: { id: ids.locationA1 },
      include: { agency: true },
    });
    expect(Object.keys(res.body).sort()).toEqual(
      ['agencyName', 'capabilities', 'expiresAt', 'locationName', 'platforms', 'providers'].sort(),
    );
    expect(res.body).toMatchObject({
      agencyName: location.agency.name,
      locationName: location.name,
      capabilities: ['PUBLISH', 'READ_METRICS'],
    });
    expect((res.body.platforms as string[]).sort()).toEqual(['FACEBOOK', 'INSTAGRAM']);
    expect(new Date(res.body.expiresAt as string).getTime()).toBeGreaterThan(Date.now() + 6 * DAY);
  });

  it('[CON-10.1] providers: só os configurados que atendem alguma rede do convite', async () => {
    const both = await createInvite(['INSTAGRAM', 'TIKTOK']);
    expect((await pub.inspect(both.token)).body.providers.sort()).toEqual([
      'META_FACEBOOK',
      'META_INSTAGRAM',
    ]);
    const facebook = await createInvite(['FACEBOOK']);
    expect((await pub.inspect(facebook.token)).body.providers).toEqual(['META_FACEBOOK']);
    const notConfigured = await createInvite(['YOUTUBE', 'TIKTOK']);
    expect((await pub.inspect(notConfigured.token)).body.providers).toEqual([]);
  });

  it('[CON-10.4][CON-11.4] inexistente, vencido, revogado, arquivada e ids trocados → mesmo INVITE_INVALID', async () => {
    const valid = await createInvite(['INSTAGRAM']);
    const parts = parseInviteToken(valid.token)!;
    const [, , secret] = valid.token.split('.');
    const swap = (agencyId: string, locationId: string) => {
      const [a, l] = buildInviteToken(agencyId, locationId).token.split('.');
      return `${a}.${l}.${secret}`;
    };
    // Mesmo segredo, com a agência ou a sub-conta de outro lugar.
    expectInvalid(await pub.inspect(swap(ids.agencyB, parts.locationId)), 'agência trocada');
    expectInvalid(await pub.inspect(swap(parts.agencyId, ids.locationA2)), 'sub-conta trocada');
    expectInvalid(await pub.inspect(swap(ids.agencyB, ids.locationB1)), 'outra agência inteira');
    expectInvalid(await pub.inspect(buildInviteToken(ids.agencyA, ids.locationA1).token), 'inexistente');

    const expired = await createInvite(['INSTAGRAM']);
    await db.socialConnectInvite.update({ where: { id: expired.id }, data: { expiresAt: new Date() } });
    expectInvalid(await pub.inspect(expired.token), 'vencido');

    const revoked = await createInvite(['INSTAGRAM']);
    await db.socialConnectInvite.update({ where: { id: revoked.id }, data: { revokedAt: new Date() } });
    expectInvalid(await pub.inspect(revoked.token), 'revogado');

    const archived = await createInvite(['INSTAGRAM'], ids.locationA2);
    await db.location.update({ where: { id: ids.locationA2 }, data: { status: 'ARCHIVED' } });
    expectInvalid(await pub.inspect(archived.token), 'arquivada');

    // O válido continua válido.
    expect((await pub.inspect(valid.token)).status).toBe(200);
  });
});

describe('[CON-10.2] início do fluxo pelo convite', () => {
  it('[CON-10.2][CON-11.1] o fluxo fica amarrado à sub-conta e ao convite, sem usuário', async () => {
    const { token, id } = await createInvite(['INSTAGRAM']);
    const res = await pub.start(token, 'META_INSTAGRAM');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const state = new URL(res.body.authorizeUrl as string).searchParams.get('state')!;
    const flow = JSON.parse((await redis.get(`oauth:flow:${state.split('.')[0]}`))!);
    expect(flow).toMatchObject({
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      actor: { kind: 'invite', inviteId: id },
      provider: 'META_INSTAGRAM',
      mode: 'connect',
      platforms: ['INSTAGRAM'],
    });
    expect(await redis.pttl(`oauth:flow:${state.split('.')[0]}`)).toBeLessThanOrEqual(15 * 60_000);
  });

  it('[CON-10.2] provedor que não atende nenhuma rede do convite → PLATFORM_NOT_IN_INVITE, sem fluxo', async () => {
    const { token } = await createInvite(['INSTAGRAM']);
    for (const provider of ['TIKTOK', 'GOOGLE'] as const) {
      const res = await pub.start(token, provider);
      expect(res.status, provider).toBe(400);
      expect(res.body.error.code).toBe('PLATFORM_NOT_IN_INVITE');
    }
    expect(await redis.keys('oauth:flow:*')).toEqual([]);
  });

  it('[CON-10.4] convite inválido no início → INVITE_INVALID, sem fluxo', async () => {
    const { token, id } = await createInvite(['INSTAGRAM']);
    await db.socialConnectInvite.update({ where: { id }, data: { revokedAt: new Date() } });
    expectInvalid(await pub.start(token, 'META_INSTAGRAM'));
    expect(await redis.keys('oauth:flow:*')).toEqual([]);
  });
});

describe('[CON-10.2] seleção e confirmação pelo convite', () => {
  it('[CON-10.2][CON-10.6][CON-13.1] grava na sub-conta do convite, com o convite como origem', async () => {
    const { token, id } = await createInvite(['INSTAGRAM', 'FACEBOOK']);
    const { grantId } = await inviteGrant(token);
    const grant = await db.socialGrant.findUniqueOrThrow({ where: { id: grantId } });
    expect(grant).toMatchObject({ locationId: ids.locationA1, inviteId: id, createdByUserId: null });

    const candidates = await pub.candidates(token, grantId);
    expect(candidates.status, JSON.stringify(candidates.body)).toBe(200);
    expect(candidates.body.candidates.map((c: { availability: string }) => c.availability)).toEqual([
      'AVAILABLE',
      'AVAILABLE',
    ]);

    const res = await pub.confirm(token, grantId, ['fake-facebook', 'fake-instagram']);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    // CON-10.6: só rede, tipo e nome.
    expect(res.body).toEqual([
      { platform: 'FACEBOOK', type: 'FACEBOOK_PAGE', name: 'Conta FACEBOOK' },
      { platform: 'INSTAGRAM', type: 'INSTAGRAM_BUSINESS', name: 'Conta INSTAGRAM' },
    ]);

    const accounts = await db.socialAccount.findMany({ where: { locationId: ids.locationA1 } });
    expect(accounts).toHaveLength(2);
    for (const account of accounts) {
      expect(account).toMatchObject({ status: 'ACTIVE', connectedViaInviteId: id, connectedByUserId: null });
    }

    const logs = await db.auditLog.findMany({ where: { locationId: ids.locationA1 } });
    const connected = logs.filter((l) => l.action === 'social_account.connected');
    expect(connected).toHaveLength(2);
    for (const log of connected) {
      expect(log.userId).toBeNull();
      expect(log.data).toMatchObject({ actor: 'invite', inviteId: id, authProvider: 'META_FACEBOOK' });
    }
    const used = logs.filter((l) => l.action === 'connect_invite.used');
    expect(used).toHaveLength(1);
    expect(used[0]).toMatchObject({ entity: 'connect_invite', entityId: id, userId: null });
    expect(used[0]!.data).toMatchObject({ actor: 'invite', inviteId: id });

    // CON-09.3: a lista da sub-conta conta as contas do convite.
    const invite = await db.socialConnectInvite.findUniqueOrThrow({
      where: { id },
      include: { _count: { select: { accounts: true } } },
    });
    expect(invite._count.accounts).toBe(2);
  });

  it('[CON-09.1][CON-10.3] candidatos de redes fora do convite não chegam à seleção', async () => {
    const { token } = await createInvite(['INSTAGRAM']);
    const { grantId } = await inviteGrant(token, 'META_FACEBOOK');
    const res = await pub.candidates(token, grantId);
    expect(res.body.candidates.map((c: { externalId: string }) => c.externalId)).toEqual(['fake-instagram']);
    const refused = await pub.confirm(token, grantId, ['fake-facebook']);
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('VALIDATION_ERROR');
    expect(await db.socialAccount.count({ where: { locationId: ids.locationA1 } })).toBe(0);
  });

  it('[CON-09.1] login sem conta das redes do convite → NO_ELIGIBLE_ACCOUNTS, sem grant', async () => {
    const { token } = await createInvite(['FACEBOOK']);
    const started = await pub.start(token, 'META_FACEBOOK');
    const state = new URL(started.body.authorizeUrl as string).searchParams.get('state')!;
    fake('META_FACEBOOK').candidates = fake('META_FACEBOOK').candidates.filter(
      (c) => c.platform === 'INSTAGRAM',
    );
    const res = await http().get('/api/v1/oauth/meta-facebook/callback').query({ code: CODE, state });
    expect(res.headers.location).toContain('erro=NO_ELIGIBLE_ACCOUNTS');
    expect(await db.socialGrant.count({ where: { locationId: ids.locationA1 } })).toBe(0);
  });

  it('[CON-09.5] o mesmo convite serve para várias conexões', async () => {
    const { token, id } = await createInvite(['INSTAGRAM', 'FACEBOOK']);
    const first = await inviteGrant(token, 'META_FACEBOOK');
    expect((await pub.confirm(token, first.grantId, ['fake-facebook'])).status).toBe(201);
    const second = await inviteGrant(token, 'META_INSTAGRAM');
    expect((await pub.confirm(token, second.grantId, ['fake-instagram'])).status).toBe(201);
    expect(await db.socialAccount.count({ where: { connectedViaInviteId: id } })).toBe(2);
    expect((await pub.inspect(token)).status).toBe(200);
  });

  it('[CON-10.5] revogado ou vencido no meio do fluxo → INVITE_INVALID e nada é gravado', async () => {
    for (const change of [{ revokedAt: new Date() }, { expiresAt: new Date(Date.now() - 1000) }]) {
      const { token, id } = await createInvite(['INSTAGRAM']);
      const { grantId } = await inviteGrant(token, 'META_INSTAGRAM');
      await db.socialConnectInvite.update({ where: { id }, data: change });
      expectInvalid(await pub.confirm(token, grantId, ['fake-instagram']), JSON.stringify(change));
      expectInvalid(await pub.candidates(token, grantId));
    }
    expect(await db.socialAccount.count({ where: { locationId: ids.locationA1 } })).toBe(0);
    expect(await db.auditLog.count({ where: { agencyId: ids.agencyA, action: 'connect_invite.used' } })).toBe(
      0,
    );
  });

  it('[CON-10.5] a transação relê o convite: revogado depois da porta de entrada não grava', async () => {
    const { token, id } = await createInvite(['INSTAGRAM']);
    const { grantId } = await inviteGrant(token, 'META_INSTAGRAM');
    await db.socialConnectInvite.update({ where: { id }, data: { revokedAt: new Date() } });
    // Direto na seleção, como se a revogação chegasse entre a conferência do token e a transação.
    const attempt = runInTenant({ agencyId: ids.agencyA, locationId: ids.locationA1 }, () =>
      app.get(SelectionService).confirm(ids.locationA1, { inviteId: id }, grantId, ['fake-instagram']),
    );
    await expect(attempt).rejects.toMatchObject({ code: 'INVITE_INVALID' });
    expect(await db.socialAccount.count({ where: { locationId: ids.locationA1 } })).toBe(0);
    expect(await db.socialGrant.findUnique({ where: { id: grantId } })).toMatchObject({ status: 'PENDING' });
  });
});

describe('[CON-03.2] conta conectada em outra sub-conta', () => {
  it('[CON-03.2] pelo convite, CONNECTED_ELSEWHERE e o 409 nunca trazem o nome da outra sub-conta', async () => {
    // A conta do Instagram já está na A2 (fluxo do próprio convite da A2).
    const other = await createInvite(['INSTAGRAM'], ids.locationA2);
    const otherGrant = await inviteGrant(other.token, 'META_INSTAGRAM');
    expect((await pub.confirm(other.token, otherGrant.grantId, ['fake-instagram'])).status).toBe(201);

    const { token } = await createInvite(['INSTAGRAM']);
    const { grantId } = await inviteGrant(token, 'META_INSTAGRAM');
    const candidates = await pub.candidates(token, grantId);
    expect(candidates.body.candidates).toEqual([
      expect.objectContaining({ externalId: 'fake-instagram', availability: 'CONNECTED_ELSEWHERE' }),
    ]);
    expect(candidates.body.candidates[0]).not.toHaveProperty('elsewhereLocationName');

    const res = await pub.confirm(token, grantId, ['fake-instagram']);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ACCOUNT_ALREADY_CONNECTED');
    const locationA2 = await db.location.findUniqueOrThrow({ where: { id: ids.locationA2 } });
    expect(JSON.stringify(res.body)).not.toContain(locationA2.name);
    expect(res.body.error.details.accounts).toEqual([{ externalId: 'fake-instagram' }]);
  });
});

describe('[CON-11.3] grant de outro ator', () => {
  it('[CON-11.3] grant de outro convite → 404, nos candidatos e na confirmação', async () => {
    const mine = await createInvite(['INSTAGRAM']);
    const other = await createInvite(['INSTAGRAM']);
    const { grantId } = await inviteGrant(other.token, 'META_INSTAGRAM');
    for (const res of [
      await pub.candidates(mine.token, grantId),
      await pub.confirm(mine.token, grantId, ['fake-instagram']),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    }
    expect(await db.socialAccount.count({ where: { locationId: ids.locationA1 } })).toBe(0);
  });

  it('[CON-11.3] grant iniciado por um usuário não é alcançado pelo convite, nem o do convite pelo usuário', async () => {
    const { token } = await createInvite(['INSTAGRAM']);
    const auth = `Bearer ${new JwtService().sign(
      { sub: manager, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
      { secret: TEST_JWT_SECRET, expiresIn: 900 },
    )}`;
    const started = await http()
      .post(`/api/v1/locations/${ids.locationA1}/social-oauth/start`)
      .set('Authorization', auth)
      .send({ provider: 'META_INSTAGRAM' });
    const state = new URL(started.body.authorizeUrl as string).searchParams.get('state')!;
    const back = await http().get('/api/v1/oauth/meta-instagram/callback').query({ code: CODE, state });
    const userGrant = new URL(back.headers.location as string).searchParams.get('grant')!;
    expect((await pub.candidates(token, userGrant)).status).toBe(404);

    const { grantId: inviteGrantId } = await inviteGrant(token, 'META_INSTAGRAM');
    const res = await http()
      .get(`/api/v1/locations/${ids.locationA1}/social-grants/${inviteGrantId}/candidates`)
      .set('Authorization', auth);
    expect(res.status).toBe(404);
  });

  it('[CON-11.4] grant de outra sub-conta pelo token de um convite da A1 → 404', async () => {
    const otherLocation = await createInvite(['INSTAGRAM'], ids.locationA2);
    const { grantId } = await inviteGrant(otherLocation.token, 'META_INSTAGRAM');
    const { token } = await createInvite(['INSTAGRAM']);
    expect((await pub.candidates(token, grantId)).status).toBe(404);
    expect((await pub.confirm(token, grantId, ['fake-instagram'])).status).toBe(404);
  });
});

describe('[CON-10.7] e-mail das contas conectadas pelo convite', () => {
  const sent: MailMessage[] = [];
  const mailer = () =>
    new InviteConnectedMailer(
      app.get(AppPrismaService),
      new RecipientsService(app.get(AppPrismaService)),
      { send: async (message: MailMessage) => void sent.push(message) } as unknown as MailAdapter,
      { APP_URL: TEST_APP_URL } as Env,
      app.get(NotificationsService),
    );
  const deliver = (job: InviteAccountsConnectedJob) =>
    runInTenant({ agencyId: job.agencyId, locationId: job.locationId }, () => mailer().send(job));

  beforeEach(async () => {
    sent.length = 0;
    await mailQueue().obliterate({ force: true });
  });

  async function connectViaInvite() {
    const invite = await createInvite(['INSTAGRAM', 'FACEBOOK']);
    const { grantId } = await inviteGrant(invite.token);
    expect((await pub.confirm(invite.token, grantId, ['fake-facebook', 'fake-instagram'])).status).toBe(201);
    const jobs = await inviteJobs();
    expect(jobs).toHaveLength(1);
    return { invite, grantId, job: jobs[0]! };
  }

  it('[CON-10.7] um job por confirmação, só com ids, e o e-mail vai a quem criou o convite', async () => {
    const { invite, grantId, job } = await connectViaInvite();
    expect(job.id).toBe(`invite-connected-${grantId}`);
    const accountIds = (await db.socialAccount.findMany({ where: { connectedViaInviteId: invite.id } })).map(
      (a) => a.id,
    );
    expect(job.data).toEqual({
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      inviteId: invite.id,
      accountIds: expect.arrayContaining(accountIds),
    });
    expect(job.opts.attempts).toBe(5);

    await deliver(job.data as InviteAccountsConnectedJob);
    const creator = await db.user.findUniqueOrThrow({ where: { id: manager } });
    const location = await db.location.findUniqueOrThrow({ where: { id: ids.locationA1 } });
    expect(sent.map((m) => m.to)).toEqual([creator.email]);
    expect(sent[0]!.subject).toContain(location.name);
    expect(sent[0]!.text).toContain('Conta FACEBOOK (Facebook)');
    expect(sent[0]!.text).toContain('Conta INSTAGRAM (Instagram)');
    expect(sent[0]!.text).toContain(`${TEST_APP_URL}/l/${ids.locationA1}/contas`);
  });

  it('[CON-10.7] criador inativo → MANAGERs da sub-conta; sem MANAGER → OWNER/ADMIN ativos', async () => {
    const { job } = await connectViaInvite();
    await db.user.update({ where: { id: manager }, data: { active: false } });
    const other = await db.user.create({
      data: {
        agencyId: ids.agencyA,
        agencyRole: 'MEMBER',
        name: 'Outra gestora',
        email: `${randomUUID()}@teste.local`,
      },
    });
    await db.locationUser.create({
      data: { locationId: ids.locationA1, agencyId: ids.agencyA, userId: other.id, role: 'MANAGER' },
    });
    await deliver(job.data as InviteAccountsConnectedJob);
    expect(sent.map((m) => m.to)).toEqual([other.email]);

    sent.length = 0;
    await db.locationUser.delete({
      where: { locationId_userId: { locationId: ids.locationA1, userId: other.id } },
    });
    const owner = await db.user.create({
      data: {
        agencyId: ids.agencyA,
        agencyRole: 'OWNER',
        name: 'Dona',
        email: `${randomUUID()}@teste.local`,
        passwordHash: 'hash',
      },
    });
    await deliver(job.data as InviteAccountsConnectedJob);
    const admins = await db.user.findMany({
      where: {
        agencyId: ids.agencyA,
        active: true,
        agencyRole: { in: ['OWNER', 'ADMIN'] },
        passwordHash: { not: null },
      },
    });
    expect(sent.map((m) => m.to).sort()).toEqual(admins.map((u) => u.email).sort());
    expect(sent.map((m) => m.to)).toContain(owner.email);
  });

  it('[CON-10.7] o grant confirmado de novo não gera segundo e-mail', async () => {
    const { invite, grantId } = await connectViaInvite();
    // O grant já não está PENDING: a segunda confirmação é 404 e não enfileira nada.
    expect((await pub.confirm(invite.token, grantId, ['fake-facebook'])).status).toBe(404);
    expect(await inviteJobs()).toHaveLength(1);
  });
});

describe('[CON-NF3] limite connect_invite', () => {
  it('[CON-NF3] 30 pedidos por IP em 15 min, mesmo trocando o token', async () => {
    for (let i = 0; i < RATE_LIMITS.connect_invite.limit; i++) {
      const res = await pub.inspect(buildInviteToken(ids.agencyA, ids.locationA1).token);
      expect(res.status).toBe(400);
    }
    const res = await pub.inspect(buildInviteToken(ids.agencyA, ids.locationA1).token);
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('[CON-13.2] varredura de segurança do fluxo pelo convite', () => {
  let logged: string[];

  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose', 'fatal'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(JSON.stringify(args));
      });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('[CON-13.2][CON-11.5][CON-NF1] token do convite, code, state e tokens da rede não aparecem em log, auditoria nem respostas', async () => {
    const { token } = await createInvite(['INSTAGRAM', 'FACEBOOK']);
    const secret = token.split('.')[2]!;
    const responses: unknown[] = [];
    const inspect = await pub.inspect(token);
    responses.push(inspect.body);
    // O `state` vai à rede na URL de consentimento; o resto da varredura vale para esta resposta também.
    const started = await pub.start(token, 'META_FACEBOOK');
    const authorizeUrl = started.body.authorizeUrl as string;
    const state = new URL(started.body.authorizeUrl as string).searchParams.get('state')!;
    const back = await http().get('/api/v1/oauth/meta-facebook/callback').query({ code: CODE, state });
    responses.push(back.headers.location);
    const grantId = new URL(back.headers.location as string).searchParams.get('grant')!;
    responses.push((await pub.candidates(token, grantId)).body);
    responses.push((await pub.confirm(token, grantId, ['fake-facebook', 'fake-instagram'])).body);

    const audit = JSON.stringify(await db.auditLog.findMany({ where: { agencyId: ids.agencyA } }));
    const jobs = JSON.stringify((await inviteJobs()).map((j) => j.data));
    const secrets = [
      secret,
      token,
      CODE,
      state,
      state.split('.')[1]!,
      fake('META_FACEBOOK').grant.accessToken,
      fake('META_FACEBOOK').grant.refreshToken!,
      'fake-page-token',
    ];
    for (const value of secrets) {
      expect(logged.join('\n'), `log: ${value}`).not.toContain(value);
      expect(audit, `auditoria: ${value}`).not.toContain(value);
      expect(jobs, `job: ${value}`).not.toContain(value);
      expect(JSON.stringify(responses), `resposta: ${value}`).not.toContain(value);
      if (!state.includes(value)) expect(authorizeUrl, `authorizeUrl: ${value}`).not.toContain(value);
    }
    // Os tokens da rede ficam cifrados no banco.
    const stored = JSON.stringify([
      await db.socialGrant.findMany({ where: { locationId: ids.locationA1 } }),
      await db.socialAccount.findMany({ where: { locationId: ids.locationA1 } }),
    ]);
    for (const value of ['fake-access-token', 'fake-refresh-token', 'fake-page-token']) {
      expect(stored).not.toContain(value);
    }
  });
});
