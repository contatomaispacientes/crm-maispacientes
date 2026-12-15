/**
 * Aprovação interna e trava no envio (spec 08, tarefa 3), com Postgres, RLS e Redis reais, a api e o
 * worker com o publisher falso.
 */
import { randomUUID } from 'node:crypto';
import type { ApprovalMode, ApprovalStatus, PostTargetStatus } from '@crmsociais/shared';
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Job } from 'bullmq';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createWorker } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { FakePublisher } from '../../src/integrations/social/publishers/fake.publisher';
import { PublisherRegistry } from '../../src/integrations/social/publishers/publisher-registry';
import { PostDispatcher } from '../../src/modules/posts/post-dispatcher';
import type { PublishJob } from '../../src/modules/posts/publish-queue';
import { FacebookPublishProcessor } from '../../src/modules/posts/publish.processor';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET, TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });

let app: INestApplication;
let worker: INestApplicationContext;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let userId: string;
let accountId: string;
let fake: FakePublisher;

type Role = 'MANAGER' | 'EDITOR' | 'VIEWER';

const api = () => request(app.getHttpServer());
const base = (locationId = ids.locationA1) => `/api/v1/locations/${locationId}`;

async function as(role: Role) {
  await db.locationUser.updateMany({ where: { userId, locationId: ids.locationA1 }, data: { role } });
  return `Bearer ${new JwtService().sign(
    { sub: userId, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  )}`;
}

async function act(role: Role, postId: string, body: Record<string, unknown>) {
  const version = body.version ?? (await db.post.findUniqueOrThrow({ where: { id: postId } })).version;
  return api()
    .post(`${base()}/posts/${postId}/approval`)
    .set('Authorization', await as(role))
    .send({ ...body, version });
}

const setMode = (mode: ApprovalMode) =>
  db.location.update({ where: { id: ids.locationA1 }, data: { approvalMode: mode } });

interface SeedTarget {
  status: PostTargetStatus;
  runAt?: Date | null;
  holdReason?: 'OVERDUE' | 'APPROVAL_PENDING';
  attempt?: number;
}

/** Post do Facebook em texto direto no banco, com o status de aprovação pedido. */
async function seedPost(
  targets: SeedTarget[] = [{ status: 'DRAFT' }],
  approvalStatus: ApprovalStatus = 'NONE',
  locationId = ids.locationA1,
) {
  const post = await db.post.create({
    data: { locationId, caption: 'Legenda do post', createdBy: userId, approvalStatus },
  });
  const rows = [];
  for (const t of targets) {
    rows.push(
      await db.postTarget.create({
        data: {
          postId: post.id,
          locationId,
          accountId,
          platform: 'FACEBOOK',
          format: 'TEXT',
          status: t.status,
          holdReason: t.holdReason,
          attempt: t.attempt ?? 0,
          runAt: t.runAt === undefined ? (t.status === 'DRAFT' ? null : new Date(Date.now() + DAY)) : t.runAt,
          ...(t.status === 'QUEUED' && { queuedAt: new Date() }),
        },
      }),
    );
  }
  return { postId: post.id, targets: rows };
}

const postOf = (id: string) => db.post.findUniqueOrThrow({ where: { id } });
const target = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id } });
const events = (postId: string) =>
  db.postApprovalEvent.findMany({ where: { postId }, orderBy: { createdAt: 'asc' } });
const logs = (action: string) =>
  db.auditLog.findMany({ where: { agencyId: ids.agencyA, action }, orderBy: { createdAt: 'asc' } });

const publishJob = (targetId: string, attempt = 1) =>
  ({
    id: randomUUID(),
    name: 'publish',
    data: { agencyId: ids.agencyA, locationId: ids.locationA1, targetId, attempt },
  }) as Job<PublishJob>;
const runPublish = (targetId: string, attempt = 1) =>
  worker.get(FacebookPublishProcessor).process(publishJob(targetId, attempt));

const minuteFromNow = (minutes: number) => {
  const at = new Date(Date.now() + minutes * MINUTE);
  at.setUTCSeconds(0, 0);
  return at;
};

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  await redis.flushdb();
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
  Object.assign(process.env, testEnv());
  worker = await createWorker();
  await whenRedisReady(worker.get(REDIS));
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await redis.flushdb();
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  const grant = await db.socialGrant.create({
    data: {
      locationId: ids.locationA1,
      authProvider: 'META_FACEBOOK',
      externalUserId: `pessoa-${randomUUID()}`,
      status: 'ACTIVE',
      accessTokenEnc: cipher.encrypt('token-do-grant'),
      scopes: ['escopo'],
      createdByUserId: userId,
    },
  });
  accountId = (
    await db.socialAccount.create({
      data: {
        locationId: ids.locationA1,
        grantId: grant.id,
        platform: 'FACEBOOK',
        authProvider: 'META_FACEBOOK',
        type: 'FACEBOOK_PAGE',
        externalId: `pagina-${randomUUID()}`,
        name: 'Página da clínica',
        accessTokenEnc: cipher.encrypt('token-da-pagina'),
        status: 'ACTIVE',
        statusChangedAt: new Date(),
        connectedAt: new Date(),
      },
    })
  ).id;
  fake = worker.get(PublisherRegistry).get('FACEBOOK') as FakePublisher;
  fake.reset();
});

afterAll(async () => {
  await worker.close();
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[APR-01] modo de aprovação', () => {
  it('[APR-01.1][APR-06.1][APR-06.4] quem publica muda o modo, com auditoria; EDITOR recebe 403', async () => {
    const editor = await api()
      .put(`${base()}/approval-mode`)
      .set('Authorization', await as('EDITOR'))
      .send({ mode: 'INTERNAL' });
    expect(editor.status).toBe(403);

    const res = await api()
      .put(`${base()}/approval-mode`)
      .set('Authorization', await as('MANAGER'))
      .send({ mode: 'INTERNAL' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ id: ids.locationA1, approvalMode: 'INTERNAL', myRole: 'MANAGER' });
    const detail = await api()
      .get(base())
      .set('Authorization', await as('VIEWER'));
    expect(detail.body.approvalMode).toBe('INTERNAL');
    expect((await db.location.findUniqueOrThrow({ where: { id: ids.locationA1 } })).approvalMode).toBe(
      'INTERNAL',
    );
    const [log] = await logs('location.approval_mode_changed');
    expect(log).toMatchObject({
      userId,
      entityId: ids.locationA1,
      data: { before: 'NONE', after: 'INTERNAL' },
    });
  });

  it('[APR-01.2] sem aprovação, as ações respondem APPROVAL_DISABLED e agendar não mexe no status', async () => {
    const { postId } = await seedPost();
    const res = await act('EDITOR', postId, { action: 'SUBMIT' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('APPROVAL_DISABLED');

    const scheduled = await api()
      .post(`${base()}/posts/${postId}/schedule`)
      .set('Authorization', await as('MANAGER'))
      .send({ at: minuteFromNow(120).toISOString() });
    expect(scheduled.status, JSON.stringify(scheduled.body)).toBe(200);
    expect(scheduled.body.approvalStatus).toBe('NONE');
    expect(await events(postId)).toEqual([]);
  });

  it('[APR-01.3] mudar o modo não mexe nos status; voltar a NONE solta o que a trava reteve', async () => {
    const { postId, targets } = await seedPost(
      [{ status: 'ON_HOLD', holdReason: 'APPROVAL_PENDING', runAt: new Date(Date.now() + DAY) }],
      'PENDING_INTERNAL',
    );
    await setMode('INTERNAL');
    const res = await api()
      .put(`${base()}/approval-mode`)
      .set('Authorization', await as('MANAGER'))
      .send({ mode: 'NONE' });
    expect(res.status).toBe(200);
    expect((await postOf(postId)).approvalStatus).toBe('PENDING_INTERNAL');
    expect(await target(targets[0]!.id)).toMatchObject({ status: 'SCHEDULED', holdReason: null });
  });
});

describe('[APR-02] aprovação interna', () => {
  beforeEach(() => setMode('INTERNAL'));

  it('[APR-02.1][APR-06.1][APR-06.4] EDITOR envia para aprovação: evento, auditoria e PostDetail', async () => {
    const { postId } = await seedPost();
    const res = await act('EDITOR', postId, { action: 'SUBMIT' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      id: postId,
      approvalStatus: 'PENDING_INTERNAL',
      approvalMode: 'INTERNAL',
    });
    const [event] = await events(postId);
    expect(event).toMatchObject({
      action: 'SUBMIT',
      fromStatus: 'NONE',
      toStatus: 'PENDING_INTERNAL',
      postVersion: 1,
      userId,
      linkId: null,
    });
    const [log] = await logs('post.approval_submitted');
    expect(log).toMatchObject({ userId, entityId: postId, data: { from: 'NONE', to: 'PENDING_INTERNAL' } });
  });

  it('[APR-02.2][APR-06.1] EDITOR não aprova nem pede ajuste (403); MANAGER aprova com a versão', async () => {
    const { postId } = await seedPost([{ status: 'DRAFT' }], 'PENDING_INTERNAL');
    expect((await act('EDITOR', postId, { action: 'APPROVE' })).status).toBe(403);
    expect((await act('EDITOR', postId, { action: 'REQUEST_CHANGES', comment: 'Troque' })).status).toBe(403);
    expect((await act('VIEWER', postId, { action: 'SUBMIT' })).status).toBe(403);

    const res = await act('MANAGER', postId, { action: 'APPROVE' });
    expect(res.status).toBe(200);
    expect(res.body.approvalStatus).toBe('APPROVED');
    expect(await postOf(postId)).toMatchObject({ approvalStatus: 'APPROVED', approvedVersion: 1 });
    expect(await logs('post.approval_approved')).toHaveLength(1);
  });

  it('[APR-02.2] no modo interno e cliente, aprovar leva a PENDING_CLIENT', async () => {
    await setMode('INTERNAL_AND_CLIENT');
    const { postId } = await seedPost([{ status: 'DRAFT' }], 'PENDING_INTERNAL');
    const res = await act('MANAGER', postId, { action: 'APPROVE' });
    expect(res.body.approvalStatus).toBe('PENDING_CLIENT');
  });

  it('[APR-02.2] pedir ajuste exige comentário; com ele vai a CHANGES_REQUESTED e volta com SUBMIT', async () => {
    const { postId } = await seedPost([{ status: 'DRAFT' }], 'PENDING_INTERNAL');
    const empty = await act('MANAGER', postId, { action: 'REQUEST_CHANGES', comment: '   ' });
    expect(empty.status).toBe(400);
    expect(['APPROVAL_COMMENT_REQUIRED', 'VALIDATION_ERROR']).toContain(empty.body.error.code);
    expect((await postOf(postId)).approvalStatus).toBe('PENDING_INTERNAL');

    const res = await act('MANAGER', postId, { action: 'REQUEST_CHANGES', comment: 'Troque a foto' });
    expect(res.body.approvalStatus).toBe('CHANGES_REQUESTED');
    expect((await events(postId)).at(-1)).toMatchObject({ comment: 'Troque a foto' });
    expect(await logs('post.approval_changes_requested')).toHaveLength(1);
    // O comentário fica no histórico, não na auditoria.
    expect(JSON.stringify((await logs('post.approval_changes_requested'))[0]!.data)).not.toContain('foto');

    expect((await act('EDITOR', postId, { action: 'SUBMIT' })).body.approvalStatus).toBe('PENDING_INTERNAL');
  });

  it('[APR-02.2] transição fora da tabela → APPROVAL_INVALID_TRANSITION; versão velha → POST_VERSION_CONFLICT', async () => {
    const { postId } = await seedPost();
    const approve = await act('MANAGER', postId, { action: 'APPROVE' });
    expect(approve.status).toBe(409);
    expect(approve.body.error.code).toBe('APPROVAL_INVALID_TRANSITION');
    const send = await act('MANAGER', postId, { action: 'SEND_TO_CLIENT' });
    expect(send.body.error.code).toBe('APPROVAL_INVALID_TRANSITION');

    const stale = await act('EDITOR', postId, { action: 'SUBMIT', version: 7 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('POST_VERSION_CONFLICT');
    expect(await events(postId)).toEqual([]);
  });

  it('[APR-03.3] no modo cliente, quem publica envia ao cliente', async () => {
    await setMode('CLIENT');
    const { postId } = await seedPost();
    expect((await act('EDITOR', postId, { action: 'SEND_TO_CLIENT' })).status).toBe(403);
    const res = await act('MANAGER', postId, { action: 'SEND_TO_CLIENT' });
    expect(res.body.approvalStatus).toBe('PENDING_CLIENT');
    expect(await logs('post.approval_sent_to_client')).toHaveLength(1);
  });

  it('[APR-02.4] histórico com o nome de quem agiu; VIEWER lê', async () => {
    const { postId } = await seedPost();
    await act('EDITOR', postId, { action: 'SUBMIT' });
    await act('MANAGER', postId, { action: 'REQUEST_CHANGES', comment: 'Ajuste o texto' });
    const res = await api()
      .get(`${base()}/posts/${postId}/approval-events`)
      .set('Authorization', await as('VIEWER'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const items = (res.body.items ?? res.body) as Array<Record<string, unknown>>;
    expect(items.map((e) => e.action)).toEqual(['SUBMIT', 'REQUEST_CHANGES']);
    expect(items[1]).toMatchObject({ comment: 'Ajuste o texto', postVersion: 1 });
    expect(JSON.stringify(items[0])).toContain('Editor A');
  });
});

describe('[APR-02.3] aprovar ao agendar', () => {
  it('[APR-02.3] no modo interno, MANAGER agenda e o post fica aprovado por ele', async () => {
    await setMode('INTERNAL');
    const { postId } = await seedPost();
    const res = await api()
      .post(`${base()}/posts/${postId}/schedule`)
      .set('Authorization', await as('MANAGER'))
      .send({ at: minuteFromNow(120).toISOString() });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.approvalStatus).toBe('APPROVED');
    expect(await events(postId)).toEqual([
      expect.objectContaining({ action: 'AUTO_APPROVE', fromStatus: 'NONE', toStatus: 'APPROVED', userId }),
    ]);
  });

  it('[APR-02.3] criar já agendado também aprova; no interno e cliente vai a PENDING_CLIENT', async () => {
    await setMode('INTERNAL_AND_CLIENT');
    const res = await api()
      .post(`${base()}/posts`)
      .set('Authorization', await as('MANAGER'))
      .send({
        caption: 'Post novo',
        targets: [{ accountId, format: 'TEXT' }],
        schedule: { at: minuteFromNow(120).toISOString() },
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.approvalStatus).toBe('PENDING_CLIENT');
  });

  it('[APR-02.3][APR-04.2] reagendar (arrastar) um post já agendado e pendente não o aprova', async () => {
    await setMode('INTERNAL');
    const { postId } = await seedPost([{ status: 'SCHEDULED' }], 'PENDING_INTERNAL');
    const res = await api()
      .post(`${base()}/posts/${postId}/schedule`)
      .set('Authorization', await as('MANAGER'))
      .send({ at: minuteFromNow(3 * 24 * 60).toISOString() });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.approvalStatus).toBe('PENDING_INTERNAL');
    expect(await events(postId)).toEqual([]);
  });

  it('[APR-02.3][APR-05.3] no modo cliente, agendar é permitido e não aprova', async () => {
    await setMode('CLIENT');
    const { postId } = await seedPost();
    const res = await api()
      .post(`${base()}/posts/${postId}/schedule`)
      .set('Authorization', await as('MANAGER'))
      .send({ at: minuteFromNow(120).toISOString() });
    expect(res.status).toBe(200);
    expect(res.body.approvalStatus).toBe('NONE');
    expect(res.body.status).toBe('SCHEDULED');
  });
});

describe('[APR-04] edição depois da decisão', () => {
  const edit = async (role: Role, postId: string, body: object) =>
    api()
      .patch(`${base()}/posts/${postId}`)
      .set('Authorization', await as(role))
      .send({ version: (await postOf(postId)).version, ...body });

  it('[APR-04.1] EDITOR muda a legenda de um post aprovado: volta a PENDING_INTERNAL', async () => {
    await setMode('INTERNAL');
    const { postId } = await seedPost([{ status: 'DRAFT' }], 'APPROVED');
    const res = await edit('EDITOR', postId, { caption: 'Legenda nova' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.approvalStatus).toBe('PENDING_INTERNAL');
    expect((await events(postId)).at(-1)).toMatchObject({ action: 'RESET', postVersion: 2 });
    expect(await logs('post.approval_reset')).toHaveLength(1);
  });

  it('[APR-04.1] no modo interno, quem publica edita e mantém APPROVED; no cliente volta a PENDING_CLIENT', async () => {
    await setMode('INTERNAL');
    const { postId } = await seedPost([{ status: 'SCHEDULED' }], 'APPROVED');
    const kept = await edit('MANAGER', postId, { caption: 'Legenda nova' });
    expect(kept.body.approvalStatus).toBe('APPROVED');
    expect(await postOf(postId)).toMatchObject({ approvedVersion: 2 });

    await setMode('CLIENT');
    const reset = await edit('MANAGER', postId, { caption: 'Outra legenda' });
    expect(reset.status, JSON.stringify(reset.body)).toBe(200);
    expect(reset.body.approvalStatus).toBe('PENDING_CLIENT');
  });

  it('[APR-04.1] mudar formato ou opções de um destino também pede nova aprovação', async () => {
    await setMode('INTERNAL_AND_CLIENT');
    const { postId } = await seedPost([{ status: 'DRAFT' }], 'APPROVED');
    const res = await edit('EDITOR', postId, {
      targets: [{ accountId, format: 'TEXT', captionOverride: 'Só no Facebook' }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.approvalStatus).toBe('PENDING_INTERNAL');
  });

  it('[APR-04.2] reagendar, adiar em massa e mudar só o dia pretendido não mexem na aprovação', async () => {
    await setMode('CLIENT');
    const { postId } = await seedPost([{ status: 'SCHEDULED' }], 'APPROVED');
    const reschedule = await api()
      .post(`${base()}/posts/${postId}/schedule`)
      .set('Authorization', await as('MANAGER'))
      .send({ at: minuteFromNow(3 * 24 * 60).toISOString() });
    expect(reschedule.status).toBe(200);
    const shift = await api()
      .post(`${base()}/posts/bulk`)
      .set('Authorization', await as('MANAGER'))
      .send({ action: 'SHIFT', postIds: [postId], amount: 1, unit: 'DAYS' });
    expect(shift.body.succeeded, JSON.stringify(shift.body)).toBe(1);

    const draft = await seedPost([{ status: 'DRAFT' }], 'APPROVED');
    const planned = await edit('EDITOR', draft.postId, { plannedAt: minuteFromNow(600).toISOString() });
    expect(planned.status, JSON.stringify(planned.body)).toBe(200);

    expect((await postOf(postId)).approvalStatus).toBe('APPROVED');
    expect((await postOf(draft.postId)).approvalStatus).toBe('APPROVED');
    expect(await logs('post.approval_reset')).toEqual([]);
  });

  it('[APR-04.3] post aguardando o cliente, editado, continua aguardando', async () => {
    await setMode('CLIENT');
    const { postId } = await seedPost([{ status: 'DRAFT' }], 'PENDING_CLIENT');
    const res = await edit('EDITOR', postId, { caption: 'Versão nova' });
    expect(res.body).toMatchObject({ approvalStatus: 'PENDING_CLIENT', version: 2 });
    expect(await events(postId)).toEqual([]);
  });
});

describe('[APR-02.5] filtro de aprovação na lista e no calendário', () => {
  it('[APR-02.5] PENDING junta interna e cliente; CHANGES_REQUESTED separado', async () => {
    await setMode('INTERNAL_AND_CLIENT');
    const at = new Date(Date.now() + DAY);
    const internal = await seedPost([{ status: 'SCHEDULED', runAt: at }], 'PENDING_INTERNAL');
    const client = await seedPost([{ status: 'SCHEDULED', runAt: at }], 'PENDING_CLIENT');
    const changes = await seedPost([{ status: 'SCHEDULED', runAt: at }], 'CHANGES_REQUESTED');
    await seedPost([{ status: 'SCHEDULED', runAt: at }], 'APPROVED');
    // `scheduled_at` vem do gatilho dos destinos.
    const auth = await as('VIEWER');

    const pending = await api()
      .get(`${base()}/posts`)
      .query({ approval: 'PENDING' })
      .set('Authorization', auth);
    expect(pending.status, JSON.stringify(pending.body)).toBe(200);
    expect((pending.body.items as Array<{ id: string }>).map((p) => p.id).sort()).toEqual(
      [internal.postId, client.postId].sort(),
    );
    const day = at.toISOString().slice(0, 10);
    const from = new Date(Date.now() - DAY).toISOString().slice(0, 10);
    const calendar = await api()
      .get(`${base()}/posts/calendar`)
      .query({ from, to: day, approval: 'CHANGES_REQUESTED' })
      .set('Authorization', auth);
    expect(calendar.status, JSON.stringify(calendar.body)).toBe(200);
    expect(calendar.body.items).toEqual([
      expect.objectContaining({ id: changes.postId, approvalStatus: 'CHANGES_REQUESTED' }),
    ]);
    const ids_ = await api()
      .get(`${base()}/posts/ids`)
      .query({ approval: 'PENDING' })
      .set('Authorization', auth);
    expect(ids_.body.total).toBe(2);
  });
});

describe('[APR-05] trava no envio', () => {
  it('[APR-05.1] destino na hora sem aprovação fica ON_HOLD APPROVAL_PENDING e nada é enviado', async () => {
    await setMode('INTERNAL');
    for (const status of ['NONE', 'PENDING_INTERNAL', 'CHANGES_REQUESTED', 'PENDING_CLIENT'] as const) {
      const { targets } = await seedPost([{ status: 'QUEUED', attempt: 1, runAt: new Date() }], status);
      await runPublish(targets[0]!.id);
      expect(await target(targets[0]!.id), status).toMatchObject({
        status: 'ON_HOLD',
        holdReason: 'APPROVAL_PENDING',
        sendStartedAt: null,
      });
    }
    expect(fake.calls.publish).toBe(0);
    expect(fake.posted).toEqual([]);
    const held = await logs('post_target.held');
    expect(held).toHaveLength(4);
    expect(held[0]!.data).toMatchObject({ reason: 'APPROVAL_PENDING' });
  });

  it('[APR-05.1] aprovado, publica normalmente', async () => {
    await setMode('CLIENT');
    const { targets } = await seedPost([{ status: 'QUEUED', attempt: 1, runAt: new Date() }], 'APPROVED');
    await runPublish(targets[0]!.id);
    expect((await target(targets[0]!.id)).status).toBe('PUBLISHED');
    expect(fake.posted).toHaveLength(1);
  });

  it('[APR-01.2][APR-01.3] sem aprovação exigida, publica como hoje, mesmo com status antigo', async () => {
    const { targets } = await seedPost(
      [{ status: 'QUEUED', attempt: 1, runAt: new Date() }],
      'CHANGES_REQUESTED',
    );
    await runPublish(targets[0]!.id);
    expect((await target(targets[0]!.id)).status).toBe('PUBLISHED');
  });

  it('[APR-05.2] aprovar libera: futuro → SCHEDULED (com kick se perto), passado → ON_HOLD OVERDUE', async () => {
    await setMode('INTERNAL');
    const kick = vi.spyOn(app.get(PostDispatcher), 'kick').mockResolvedValue();
    const soon = await seedPost(
      [{ status: 'ON_HOLD', holdReason: 'APPROVAL_PENDING', runAt: minuteFromNow(5) }],
      'PENDING_INTERNAL',
    );
    const res = await act('MANAGER', soon.postId, { action: 'APPROVE' });
    expect(res.status).toBe(200);
    expect(await target(soon.targets[0]!.id)).toMatchObject({ status: 'SCHEDULED', holdReason: null });
    expect(kick).toHaveBeenCalledWith(ids.locationA1, [soon.targets[0]!.id]);

    const late = await seedPost(
      [{ status: 'ON_HOLD', holdReason: 'APPROVAL_PENDING', runAt: new Date(Date.now() - 10 * MINUTE) }],
      'PENDING_INTERNAL',
    );
    await act('MANAGER', late.postId, { action: 'APPROVE' });
    expect(await target(late.targets[0]!.id)).toMatchObject({ status: 'ON_HOLD', holdReason: 'OVERDUE' });
    expect(kick).toHaveBeenCalledTimes(1);
    expect(await logs('post_target.released')).toHaveLength(1);
  });

  it('[APR-05.2] no interno e cliente, aprovar internamente não libera (falta o cliente)', async () => {
    await setMode('INTERNAL_AND_CLIENT');
    const { postId, targets } = await seedPost(
      [{ status: 'ON_HOLD', holdReason: 'APPROVAL_PENDING', runAt: minuteFromNow(60) }],
      'PENDING_INTERNAL',
    );
    await act('MANAGER', postId, { action: 'APPROVE' });
    expect(await target(targets[0]!.id)).toMatchObject({ status: 'ON_HOLD', holdReason: 'APPROVAL_PENDING' });
  });

  it('[APR-NF2] corrida aprovar × publicar: nada sai sem o post aprovado no instante do envio', async () => {
    await setMode('INTERNAL');
    vi.spyOn(app.get(PostDispatcher), 'kick').mockResolvedValue();
    const seen: string[] = [];
    const original = fake.publish.bind(fake);
    vi.spyOn(fake, 'publish').mockImplementation(async (input) => {
      const post = await db.post.findFirstOrThrow({
        where: { targets: { some: { id: input.target.id } } },
        select: { approvalStatus: true },
      });
      seen.push(post.approvalStatus);
      return original(input);
    });
    for (let round = 0; round < 8; round++) {
      const { postId, targets } = await seedPost(
        [{ status: 'QUEUED', attempt: 1, runAt: new Date(Date.now() - MINUTE) }],
        'PENDING_INTERNAL',
      );
      // A ordem de partida alterna: ora a aprovação chega antes, ora a reserva.
      const publish = round % 2 ? runPublish(targets[0]!.id) : null;
      const approve = act('MANAGER', postId, { action: 'APPROVE', version: 1 });
      const [res] = await Promise.all([approve, publish ?? runPublish(targets[0]!.id)]);
      expect(res.status).toBe(200);
      const final = await target(targets[0]!.id);
      // Ou publicou depois da aprovação, ou ficou retido e a aprovação o mandou à decisão de vencido.
      expect(['PUBLISHED', 'ON_HOLD']).toContain(final.status);
      if (final.status === 'ON_HOLD') expect(final.holdReason).toBe('OVERDUE');
    }
    expect(seen.every((s) => s === 'APPROVED')).toBe(true);
  });
});

describe('[APR-06.2] isolamento', () => {
  it('[APR-06.2] post de outra sub-conta pela URL da A1 → 404 em ação e histórico', async () => {
    await setMode('INTERNAL');
    await db.location.update({ where: { id: ids.locationA2 }, data: { approvalMode: 'INTERNAL' } });
    const other = await db.post.create({
      data: { locationId: ids.locationA2, caption: 'Outro', createdBy: userId },
    });
    const res = await act('MANAGER', other.id, { action: 'SUBMIT', version: 1 });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('POST_NOT_FOUND');
    const history = await api()
      .get(`${base()}/posts/${other.id}/approval-events`)
      .set('Authorization', await as('MANAGER'));
    expect(history.status).toBe(404);
    expect((await postOf(other.id)).approvalStatus).toBe('NONE');
  });
});

describe('[APR-06.3] limite', () => {
  it('[APR-06.3] posts_write: o 121º pedido de modo no minuto → 429 RATE_LIMITED com Retry-After', async () => {
    const auth = await as('MANAGER');
    const put = (mode: ApprovalMode) =>
      api().put(`${base()}/approval-mode`).set('Authorization', auth).send({ mode });
    for (let i = 0; i < 120; i++) expect((await put(i % 2 ? 'NONE' : 'INTERNAL')).status).toBe(200);
    const res = await put('CLIENT');
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });
});
