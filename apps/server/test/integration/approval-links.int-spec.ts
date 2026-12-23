/** Link de aprovação do cliente (spec 08, tarefa 4) com Postgres e Redis reais. */
import { randomUUID } from 'node:crypto';
import { APPROVAL_LINK_INVALID_MESSAGE, RATE_LIMITS } from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { buildTenantToken, parseTenantToken } from '../../src/common/security/tenant-token';
import type { ApprovalStatus, PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_APP_URL, TEST_JWT_SECRET } from '../test-api';

const PERIOD = { fromDate: '2027-05-01', toDate: '2027-05-31' };
const INTERNAL_COMMENT = 'comentário interno da equipe: não mostrar ao cliente';

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let manager: string; // MANAGER da A1
let editor: string; // EDITOR da A1
let accountA1: string;

const http = () => request(app.getHttpServer());
const bearer = (sub: string, agencyRole = 'MEMBER', agencyId = ids.agencyA) =>
  `Bearer ${new JwtService().sign(
    { sub, agencyId, agencyRole, scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  )}`;

const api = {
  create: (body: object, as = manager, locationId = ids.locationA1) =>
    http().post(`/api/v1/locations/${locationId}/approval-links`).set('Authorization', bearer(as)).send(body),
  list: (as = manager) =>
    http().get(`/api/v1/locations/${ids.locationA1}/approval-links`).set('Authorization', bearer(as)),
  revoke: (linkId: string, as = manager) =>
    http()
      .post(`/api/v1/locations/${ids.locationA1}/approval-links/${linkId}/revoke`)
      .set('Authorization', bearer(as)),
  inspect: (token: string) => http().post('/api/v1/approval-links/inspect').send({ token }),
  decide: (body: object) => http().post('/api/v1/approval-links/decisions').send(body),
};

async function newPost(
  at: string | null,
  approvalStatus: ApprovalStatus = 'NONE',
  extra: { locationId?: string; accountId?: string; deletedAt?: Date; isSeriesTemplate?: boolean } = {},
) {
  const locationId = extra.locationId ?? ids.locationA1;
  const post = await db.post.create({
    data: {
      locationId,
      caption: `Legenda ${at}`,
      createdBy: manager,
      plannedAt: at ? new Date(at) : null,
      approvalStatus,
      deletedAt: extra.deletedAt,
      isSeriesTemplate: extra.isSeriesTemplate ?? false,
    },
  });
  await db.postTarget.create({
    data: {
      postId: post.id,
      locationId,
      accountId: extra.accountId ?? accountA1,
      platform: 'INSTAGRAM',
      format: 'PHOTO',
    },
  });
  await db.postMedia.create({
    data: {
      postId: post.id,
      locationId,
      assetId: locationId === ids.locationA1 ? ids.assetA1 : ids.assetA2,
      position: 0,
    },
  });
  return post.id;
}

/** Link criado pela rota: devolve o token do fragmento, o id e a resposta. */
async function createLink(body: object = {}) {
  const res = await api.create({ ...PERIOD, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const token = (res.body.url as string).split('#')[1]!;
  return { token, id: res.body.link.id as string, body: res.body };
}

const expectInvalid = (res: request.Response, context = '') => {
  expect(res.status, `${context} ${JSON.stringify(res.body)}`).toBe(404);
  expect(res.body.error.code).toBe('APPROVAL_LINK_INVALID');
  expect(res.body.error.message).toBe(APPROVAL_LINK_INVALID_MESSAGE);
};

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
});

beforeEach(async () => {
  await redis.flushdb();
  ids = await seedTenants(db);
  editor = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  manager = (
    await db.user.create({
      data: {
        agencyId: ids.agencyA,
        agencyRole: 'MEMBER',
        name: 'Social Media Interna',
        email: `${randomUUID()}@teste.local`,
      },
    })
  ).id;
  await db.locationUser.create({
    data: { locationId: ids.locationA1, agencyId: ids.agencyA, userId: manager, role: 'MANAGER' },
  });
  await db.location.update({ where: { id: ids.locationA1 }, data: { approvalMode: 'CLIENT' } });
  accountA1 = (
    await db.socialAccount.create({
      data: {
        locationId: ids.locationA1,
        platform: 'INSTAGRAM',
        authProvider: 'META_INSTAGRAM',
        type: 'INSTAGRAM_BUSINESS',
        externalId: randomUUID(),
        name: 'Clínica no Instagram',
        avatarKey: `locations/${ids.locationA1}/social-accounts/x/avatar`,
        status: 'ACTIVE',
        statusChangedAt: new Date(),
        connectedAt: new Date(),
      },
    })
  ).id;
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[APR-03] link de aprovação: rotas internas', () => {
  it('[APR-03.1][APR-03.2] cria o link com a URL só na resposta e leva os posts do período ao cliente', async () => {
    const inside = await newPost('2027-05-10T12:00:00Z');
    const adjusted = await newPost('2027-05-11T12:00:00Z', 'CHANGES_REQUESTED');
    const outside = await newPost('2027-06-10T12:00:00Z');
    const { token, id, body } = await createLink({
      clientName: 'Dra. Ana',
      expiresInDays: 10,
      includePosts: true,
    });

    expect(body.url).toBe(`${TEST_APP_URL}/aprovar#${token}`);
    expect(parseTenantToken(token)).toMatchObject({ agencyId: ids.agencyA, locationId: ids.locationA1 });
    expect(body.link).toMatchObject({
      clientName: 'Dra. Ana',
      ...PERIOD,
      tokenHint: token.slice(-4),
      status: 'ACTIVE',
      counts: { approved: 0, pending: 2, changesRequested: 0 },
    });
    const row = await db.approvalLink.findUniqueOrThrow({ where: { id } });
    expect(row.tokenHash).not.toContain(token.split('.')[2]);
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeGreaterThan(10 * 86_400_000 - 5_000);

    const statuses = await db.post.findMany({ where: { id: { in: [inside, adjusted, outside] } } });
    const statusOf = (postId: string) => statuses.find((p) => p.id === postId)!.approvalStatus;
    expect([statusOf(inside), statusOf(adjusted), statusOf(outside)]).toEqual([
      'PENDING_CLIENT',
      'PENDING_CLIENT',
      'NONE',
    ]);
    const event = await db.postApprovalEvent.findFirstOrThrow({ where: { postId: inside } });
    expect(event).toMatchObject({ action: 'SEND_TO_CLIENT', userId: manager, linkId: null });

    // Depois da criação, nem a lista traz o token.
    const list = await api.list(editor);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(token.split('.')[2]);
    expect(list.body.items).toHaveLength(1);
  });

  it('[APR-03.1] includePosts não manda ao cliente post já publicado, em envio ou cancelado', async () => {
    const pending = await newPost('2027-05-09T12:00:00Z');
    const gone: string[] = [];
    for (const status of ['PUBLISHED', 'PUBLISHING', 'PARTIALLY_FAILED', 'CANCELED'] as const) {
      const id = await newPost('2027-05-10T12:00:00Z');
      await db.post.update({ where: { id }, data: { status } });
      gone.push(id);
    }
    const { body } = await createLink({ includePosts: true });

    expect((await db.post.findUniqueOrThrow({ where: { id: pending } })).approvalStatus).toBe(
      'PENDING_CLIENT',
    );
    const untouched = await db.post.findMany({ where: { id: { in: gone } } });
    expect(untouched.map((p) => p.approvalStatus)).toEqual(['NONE', 'NONE', 'NONE', 'NONE']);
    expect(await db.postApprovalEvent.count({ where: { postId: { in: gone } } })).toBe(0);
    expect(body.link.counts).toEqual({ approved: 0, pending: 1, changesRequested: 0 });
  });

  it('[APR-03.1] sem includePosts, nada muda de status', async () => {
    const post = await newPost('2027-05-10T12:00:00Z');
    await createLink();
    expect((await db.post.findUniqueOrThrow({ where: { id: post } })).approvalStatus).toBe('NONE');
  });

  it.each(['NONE', 'INTERNAL'] as const)(
    '[APR-03.1] modo %s sem o cliente → 409 APPROVAL_DISABLED',
    async (mode) => {
      await db.location.update({ where: { id: ids.locationA1 }, data: { approvalMode: mode } });
      const res = await api.create(PERIOD);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('APPROVAL_DISABLED');
      expect(await db.approvalLink.count({ where: { locationId: ids.locationA1 } })).toBe(0);
    },
  );

  it('[APR-03.1][APR-06.1] EDITOR não cria nem revoga link (403); só lê a lista (POSTS_VIEW)', async () => {
    const res = await api.create(PERIOD, editor);
    expect(res.status).toBe(403);
    const { id } = await createLink();
    expect((await api.revoke(id, editor)).status).toBe(403);
  });

  it('[APR-03.1] período acima de 62 dias ou validade fora de 1 a 30 → 400', async () => {
    for (const body of [
      { fromDate: '2027-05-01', toDate: '2027-07-02' },
      { ...PERIOD, expiresInDays: 0 },
      { ...PERIOD, expiresInDays: 31 },
      { fromDate: '2027-05-10', toDate: '2027-05-01' },
    ]) {
      const res = await api.create(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });

  it('[APR-03.8] lista com contagens e revogação idempotente', async () => {
    await newPost('2027-05-02T12:00:00Z', 'APPROVED');
    await newPost('2027-05-03T12:00:00Z', 'PENDING_CLIENT');
    const { token, id } = await createLink({ clientName: 'Dr. Bruno' });
    expect((await api.inspect(token)).status).toBe(200);

    const list = await api.list();
    expect(list.body.items[0]).toMatchObject({
      id,
      clientName: 'Dr. Bruno',
      status: 'ACTIVE',
      counts: { approved: 1, pending: 1, changesRequested: 0 },
      createdBy: { name: 'Social Media Interna' },
    });
    expect(list.body.items[0].lastViewedAt).not.toBeNull();

    const first = await api.revoke(id);
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('REVOKED');
    const second = await api.revoke(id);
    expect(second.body.revokedAt).toBe(first.body.revokedAt);
    expect(await db.auditLog.count({ where: { action: 'approval_link.revoked', entityId: id } })).toBe(1);
    expectInvalid(await api.inspect(token), 'revogado');
  });

  it('[APR-06.2] revogar pela A1 o link da A2 → 404 APPROVAL_LINK_NOT_FOUND, e ele continua valendo', async () => {
    const owner = (
      await db.user.create({
        data: {
          agencyId: ids.agencyA,
          agencyRole: 'OWNER',
          name: 'Dona',
          email: `${randomUUID()}@teste.local`,
        },
      })
    ).id;
    await db.location.update({ where: { id: ids.locationA2 }, data: { approvalMode: 'CLIENT' } });
    const created = await http()
      .post(`/api/v1/locations/${ids.locationA2}/approval-links`)
      .set('Authorization', bearer(owner, 'OWNER'))
      .send(PERIOD);
    expect(created.status).toBe(201);
    const res = await http()
      .post(`/api/v1/locations/${ids.locationA1}/approval-links/${created.body.link.id}/revoke`)
      .set('Authorization', bearer(owner, 'OWNER'));
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('APPROVAL_LINK_NOT_FOUND');
    expect(
      (await db.approvalLink.findUniqueOrThrow({ where: { id: created.body.link.id } })).revokedAt,
    ).toBeNull();
  });
});

describe('[APR-03] link de aprovação: página do cliente', () => {
  it('[APR-03.4] mostra agência, sub-conta, período e só os posts do período visíveis ao cliente, em ordem', async () => {
    const later = await newPost('2027-05-20T12:00:00Z', 'APPROVED');
    // 00:30 do dia 1 em São Paulo (03:30Z): dentro; 23:30 do dia 30/04 (02:30Z do dia 1): fora.
    const firstLocal = await newPost('2027-05-01T03:30:00Z', 'PENDING_CLIENT');
    await newPost('2027-05-01T02:30:00Z', 'PENDING_CLIENT');
    await newPost('2027-06-01T03:30:00Z', 'PENDING_CLIENT');
    await newPost('2027-05-05T12:00:00Z', 'NONE');
    await newPost('2027-05-06T12:00:00Z', 'PENDING_INTERNAL');
    await newPost('2027-05-07T12:00:00Z', 'PENDING_CLIENT', { deletedAt: new Date() });
    await newPost('2027-05-08T12:00:00Z', 'PENDING_CLIENT', { isSeriesTemplate: true });
    // Ajuste pedido pela equipe (não pelo cliente): não aparece.
    const internal = await newPost('2027-05-09T12:00:00Z', 'CHANGES_REQUESTED');
    await db.postApprovalEvent.create({
      data: {
        postId: internal,
        locationId: ids.locationA1,
        action: 'REQUEST_CHANGES',
        fromStatus: 'PENDING_INTERNAL',
        toStatus: 'CHANGES_REQUESTED',
        postVersion: 1,
        userId: manager,
        comment: INTERNAL_COMMENT,
      },
    });
    const { token } = await createLink({ clientName: 'Dra. Ana' });

    const res = await api.inspect(token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const location = await db.location.findUniqueOrThrow({
      where: { id: ids.locationA1 },
      include: { agency: true },
    });
    expect(res.body).toMatchObject({
      agencyName: location.agency.name,
      locationName: 'Clínica A1',
      timezone: 'America/Sao_Paulo',
      ...PERIOD,
      clientName: 'Dra. Ana',
      counts: { total: 2, approved: 1, pending: 1, changesRequested: 0 },
    });
    expect(res.body.posts.map((p: { id: string }) => p.id)).toEqual([firstLocal, later]);
    expect(res.body.posts[0]).toEqual({
      id: firstLocal,
      version: 1,
      at: '2027-05-01T03:30:00.000Z',
      status: 'PENDING_CLIENT',
      targets: [
        {
          platform: 'INSTAGRAM',
          accountName: 'Clínica no Instagram',
          accountAvatarUrl: expect.stringMatching(/\/social-accounts\/x\/avatar$/),
          format: 'PHOTO',
          caption: 'Legenda 2027-05-01T03:30:00Z',
          firstComment: null,
          collaborators: [],
        },
      ],
      media: [
        {
          url: expect.stringMatching(new RegExp(`${ids.assetA1}$`)),
          kind: 'IMAGE',
          width: null,
          height: null,
        },
      ],
      lastClientComment: null,
    });
    const link = await db.approvalLink.findFirstOrThrow({ where: { locationId: ids.locationA1 } });
    expect(link.lastViewedAt).not.toBeNull();
  });

  it('[APR-03.9] a resposta não traz comentários internos, nomes da equipe nem ids de usuário', async () => {
    const post = await newPost('2027-05-09T12:00:00Z', 'PENDING_CLIENT');
    await db.postApprovalEvent.create({
      data: {
        postId: post,
        locationId: ids.locationA1,
        action: 'SEND_TO_CLIENT',
        fromStatus: 'NONE',
        toStatus: 'PENDING_CLIENT',
        postVersion: 1,
        userId: manager,
        comment: INTERNAL_COMMENT,
      },
    });
    const { token } = await createLink();
    const text = JSON.stringify((await api.inspect(token)).body);
    expect(text).not.toContain(INTERNAL_COMMENT);
    expect(text).not.toContain('Social Media Interna');
    expect(text).not.toContain(manager);
    // Os ids da agência e da sub-conta já estão no próprio token (e na chave pública da mídia).
  });

  it('[APR-03.5] aprovar leva a APPROVED com o evento do link, sem usuário', async () => {
    const post = await newPost('2027-05-09T12:00:00Z', 'PENDING_CLIENT');
    const { token, id } = await createLink();
    const res = await api.decide({ token, postId: post, version: 1, decision: 'APPROVE' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ id: post, status: 'APPROVED' });
    const row = await db.post.findUniqueOrThrow({ where: { id: post } });
    expect(row).toMatchObject({ approvalStatus: 'APPROVED', approvedVersion: 1 });
    expect(await db.postApprovalEvent.findFirstOrThrow({ where: { postId: post } })).toMatchObject({
      action: 'CLIENT_APPROVE',
      linkId: id,
      userId: null,
    });
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'post.approval_client_approved', entityId: post },
    });
    expect(audit.userId).toBeNull();
  });

  it('[APR-03.5] pedir ajuste exige comentário; com ele, fica CHANGES_REQUESTED e visível com o comentário', async () => {
    const post = await newPost('2027-05-09T12:00:00Z', 'PENDING_CLIENT');
    const { token } = await createLink();
    for (const comment of [undefined, '   ']) {
      const res = await api.decide({ token, postId: post, version: 1, decision: 'REQUEST_CHANGES', comment });
      expect(res.status).toBe(400);
    }
    const tooLong = await api.decide({
      token,
      postId: post,
      version: 1,
      decision: 'REQUEST_CHANGES',
      comment: 'x'.repeat(2001),
    });
    expect(tooLong.status).toBe(400);
    const res = await api.decide({
      token,
      postId: post,
      version: 1,
      decision: 'REQUEST_CHANGES',
      comment: 'Trocar a foto',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ status: 'CHANGES_REQUESTED', lastClientComment: 'Trocar a foto' });
    const page = await api.inspect(token);
    expect(page.body.counts).toMatchObject({ total: 1, changesRequested: 1 });
    // Uma segunda decisão sobre o mesmo post já não vale.
    const again = await api.decide({ token, postId: post, version: 1, decision: 'APPROVE' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('APPROVAL_INVALID_TRANSITION');
  });

  it('[APR-03.6] post mudou depois que o cliente abriu → 409 POST_VERSION_CONFLICT e a página mostra a versão nova', async () => {
    const post = await newPost('2027-05-09T12:00:00Z', 'PENDING_CLIENT');
    const { token } = await createLink();
    await db.post.update({ where: { id: post }, data: { version: 2, caption: 'Legenda nova' } });
    const res = await api.decide({ token, postId: post, version: 1, decision: 'APPROVE' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('POST_VERSION_CONFLICT');
    expect((await db.post.findUniqueOrThrow({ where: { id: post } })).approvalStatus).toBe('PENDING_CLIENT');
    const page = await api.inspect(token);
    expect(page.body.posts[0]).toMatchObject({ version: 2, targets: [{ caption: 'Legenda nova' }] });
  });

  it('[APR-03.7] inexistente, vencido e revogado têm a mesma resposta', async () => {
    const post = await newPost('2027-05-09T12:00:00Z', 'PENDING_CLIENT');
    const expired = await createLink();
    await db.approvalLink.update({
      where: { id: expired.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const revoked = await createLink();
    await api.revoke(revoked.id);
    const missing = buildTenantToken(ids.agencyA, ids.locationA1).token;
    const bodies: string[] = [];
    for (const [name, token] of [
      ['inexistente', missing],
      ['vencido', expired.token],
      ['revogado', revoked.token],
    ] as const) {
      const inspect = await api.inspect(token);
      expectInvalid(inspect, name);
      expectInvalid(await api.decide({ token, postId: post, version: 1, decision: 'APPROVE' }), name);
      bodies.push(JSON.stringify(inspect.body.error));
    }
    expect(new Set(bodies).size).toBe(1);
    expect((await db.post.findUniqueOrThrow({ where: { id: post } })).approvalStatus).toBe('PENDING_CLIENT');
  });

  it('[APR-03.7] sub-conta arquivada também invalida o link', async () => {
    const { token } = await createLink();
    await db.location.update({ where: { id: ids.locationA1 }, data: { status: 'ARCHIVED' } });
    expectInvalid(await api.inspect(token));
  });

  it('[APR-06.2] post fora do período, de outra sub-conta ou fora dos status do cliente → 404 POST_NOT_FOUND', async () => {
    const outside = await newPost('2027-06-09T12:00:00Z', 'PENDING_CLIENT');
    const notSent = await newPost('2027-05-09T12:00:00Z', 'NONE');
    const accountA2 = await db.socialAccount.create({
      data: {
        locationId: ids.locationA2,
        platform: 'INSTAGRAM',
        authProvider: 'META_INSTAGRAM',
        type: 'INSTAGRAM_BUSINESS',
        externalId: randomUUID(),
        name: 'Outra',
        status: 'ACTIVE',
        statusChangedAt: new Date(),
        connectedAt: new Date(),
      },
    });
    const otherLocation = await newPost('2027-05-09T12:00:00Z', 'PENDING_CLIENT', {
      locationId: ids.locationA2,
      accountId: accountA2.id,
    });
    const { token } = await createLink();
    for (const postId of [outside, notSent, otherLocation, randomUUID()]) {
      const res = await api.decide({ token, postId, version: 1, decision: 'APPROVE' });
      expect(res.status, postId).toBe(404);
      expect(res.body.error.code).toBe('POST_NOT_FOUND');
    }
    expect((await db.post.findUniqueOrThrow({ where: { id: otherLocation } })).approvalStatus).toBe(
      'PENDING_CLIENT',
    );
    expect((await db.post.findUniqueOrThrow({ where: { id: outside } })).approvalStatus).toBe(
      'PENDING_CLIENT',
    );
  });

  it('[APR-06.2] token da A1 com os ids trocados para A2 ou B1 não abre nada', async () => {
    await db.location.update({ where: { id: ids.locationA2 }, data: { approvalMode: 'CLIENT' } });
    await newPost('2027-05-09T12:00:00Z', 'PENDING_CLIENT');
    const { token } = await createLink();
    const [, , secret] = token.split('.');
    for (const [agencyId, locationId] of [
      [ids.agencyA, ids.locationA2],
      [ids.agencyB, ids.locationB1],
      [ids.agencyB, ids.locationA1],
    ] as const) {
      const [a, l] = buildTenantToken(agencyId, locationId).token.split('.');
      expectInvalid(await api.inspect(`${a}.${l}.${secret}`), `${agencyId}/${locationId}`);
    }
  });

  it('[APR-06.3] approval_public: 60/min por IP + token, com 429 RATE_LIMITED e Retry-After', async () => {
    const { token } = await createLink();
    for (let i = 0; i < RATE_LIMITS.approval_public.limit; i++) {
      expect((await api.inspect(token)).status, `chamada ${i + 1}`).toBe(200);
    }
    const res = await api.inspect(token);
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('[APR-NF1] página do cliente com 60 posts no período: p95 ≤ 1,5 s', async () => {
    for (let i = 0; i < 60; i++) {
      const day = String((i % 30) + 1).padStart(2, '0');
      const hour = String(10 + (i % 8)).padStart(2, '0');
      await newPost(`2027-05-${day}T${hour}:00:00Z`, i % 3 === 0 ? 'APPROVED' : 'PENDING_CLIENT');
    }
    const { token } = await createLink();
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const start = performance.now();
      const res = await api.inspect(token);
      times.push(performance.now() - start);
      expect(res.status).toBe(200);
      expect(res.body.posts).toHaveLength(60);
    }
    times.sort((a, b) => a - b);
    expect(times[Math.ceil(times.length * 0.95) - 1]).toBeLessThanOrEqual(1500);
  });
});
