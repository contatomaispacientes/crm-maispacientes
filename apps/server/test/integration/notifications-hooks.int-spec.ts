/**
 * Ganchos das notificações (spec 09, tarefa 4), com Postgres, RLS e Redis reais, a api e o worker:
 * cada evento cria as notificações certas e só elas, o resumo do cliente junta as decisões da janela
 * num e-mail por pessoa, e os e-mails que já existiam respeitam as preferências.
 */
import { randomUUID } from 'node:crypto';
import type { ApprovalMode, ApprovalStatus, NotificationGroup, NotificationKind } from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Job, Queue } from 'bullmq';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createWorker } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { MailAdapter, type MailMessage } from '../../src/integrations/mail/mail.adapter';
import { FakePublisher } from '../../src/integrations/social/publishers/fake.publisher';
import { PublisherRegistry } from '../../src/integrations/social/publishers/publisher-registry';
import { startOccurrenceApproval } from '../../src/modules/approvals/approval-store';
import { AuditService } from '../../src/modules/audit/audit.service';
import { ConnectionNoticeMailer } from '../../src/modules/connections/connection-notice.mailer';
import { InviteConnectedMailer } from '../../src/modules/connections/invite-connected.mailer';
import {
  CLIENT_DECISIONS_DIGEST_JOB,
  type ClientDecisionsDigestJob,
  DIGEST_WINDOW_MS,
  digestWindowStart,
} from '../../src/modules/notifications/client-decisions-digest';
import { NotificationsService } from '../../src/modules/notifications/notifications.service';
import { PostFailedMailer } from '../../src/modules/posts/post-failed-mail';
import type { PublishJob } from '../../src/modules/posts/publish-queue';
import { FacebookPublishProcessor } from '../../src/modules/posts/publish.processor';
import { ReportDeliveryService } from '../../src/modules/reports/report-delivery.service';
import { MAIL_QUEUE, type MailJob } from '../../src/modules/users/mail-queue';
import { MailProcessor } from '../../src/modules/users/mail.processor';
import { AppPrismaService } from '../../src/prisma/app-prisma.service';
import { seedTenants, superClient, type TenantFixture } from '../db';
import {
  createTestApi,
  TEST_APP_URL,
  TEST_JWT_SECRET,
  TEST_TOKEN_ENCRYPTION_KEY,
  testEnv,
} from '../test-api';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });

let app: INestApplication;
let worker: INestApplicationContext;
let redis: Redis;
let db: PrismaClient;
let mailQueue: Queue<MailJob>;
let ids: TenantFixture;
let editor: string; // EDITOR da A1 (fixture), autor dos posts
let manager: string; // MEMBER MANAGER da A1
let owner: string; // OWNER com senha
let otherManager: string; // MANAGER só da A2
let accountId: string;
let fake: FakePublisher;

const api = () => request(app.getHttpServer());
const base = (locationId = ids.locationA1) => `/api/v1/locations/${locationId}`;
const bearer = (sub: string, agencyRole = 'MEMBER') =>
  `Bearer ${new JwtService().sign(
    { sub, agencyId: ids.agencyA, agencyRole, scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  )}`;

async function act(as: string, postId: string, body: Record<string, unknown>) {
  const { version } = await db.post.findUniqueOrThrow({ where: { id: postId } });
  return api()
    .post(`${base()}/posts/${postId}/approval`)
    .set('Authorization', bearer(as))
    .send({ version, ...body });
}

const setMode = (mode: ApprovalMode) =>
  db.location.update({ where: { id: ids.locationA1 }, data: { approvalMode: mode } });

async function seedPost(
  approvalStatus: ApprovalStatus = 'NONE',
  targets: Array<{ status: 'DRAFT' | 'QUEUED' | 'FAILED'; runAt?: Date }> = [{ status: 'DRAFT' }],
  plannedAt: Date | null = null,
) {
  const post = await db.post.create({
    data: { locationId: ids.locationA1, caption: 'Legenda', createdBy: editor, approvalStatus, plannedAt },
  });
  const rows = [];
  for (const [i, t] of targets.entries()) {
    const account =
      i === 0
        ? accountId
        : (
            await db.socialAccount.create({
              data: {
                locationId: ids.locationA1,
                platform: 'FACEBOOK',
                authProvider: 'META_FACEBOOK',
                type: 'FACEBOOK_PAGE',
                externalId: `pagina-${randomUUID()}`,
                name: `Página ${i + 1}`,
                accessTokenEnc: cipher.encrypt('token-da-pagina'),
                status: 'ACTIVE',
                statusChangedAt: new Date(),
                connectedAt: new Date(),
                grantId: (await db.socialAccount.findUniqueOrThrow({ where: { id: accountId } })).grantId,
              },
            })
          ).id;
    rows.push(
      await db.postTarget.create({
        data: {
          postId: post.id,
          locationId: ids.locationA1,
          accountId: account,
          platform: 'FACEBOOK',
          format: 'TEXT',
          status: t.status,
          attempt: t.status === 'DRAFT' ? 0 : 1,
          runAt: t.status === 'DRAFT' ? null : (t.runAt ?? new Date(Date.now() - 5_000)),
          ...(t.status === 'QUEUED' && { queuedAt: new Date() }),
          ...(t.status === 'FAILED' && { failureReason: 'CONTENT_REJECTED', failureMessage: 'Recusado.' }),
        },
      }),
    );
  }
  return { postId: post.id, targets: rows };
}

/** Notificações gravadas (superusuário, sem RLS), ordenadas por pessoa. */
const notifications = (where: { kind?: NotificationKind; locationId?: string } = {}) =>
  db.notification.findMany({
    where: { agencyId: ids.agencyA, ...where },
    orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
  });
const recipientsOf = async (kind: NotificationKind) =>
  (await notifications({ kind })).map((n) => n.userId).sort();

const disableEmail = (userId: string, groups: NotificationGroup[]) =>
  db.notificationPreference.create({ data: { userId, agencyId: ids.agencyA, emailDisabled: groups } });

const runPublish = (targetId: string, attempt = 1) =>
  worker.get(FacebookPublishProcessor).process({
    id: randomUUID(),
    name: 'publish',
    data: { agencyId: ids.agencyA, locationId: ids.locationA1, targetId, attempt },
  } as Job<PublishJob>);

/** Captura os e-mails do worker. */
function captureMail(): MailMessage[] {
  const sent: MailMessage[] = [];
  vi.spyOn(worker.get(MailAdapter), 'send').mockImplementation(async (m) => void sent.push(m));
  return sent;
}

const inTenant = <T>(fn: () => Promise<T>) =>
  runInTenant({ agencyId: ids.agencyA, locationId: ids.locationA1 }, fn);

async function addUser(
  name: string,
  agencyRole: 'OWNER' | 'ADMIN' | 'MEMBER',
  role?: 'MANAGER',
  location?: string,
) {
  const user = await db.user.create({
    data: {
      agencyId: ids.agencyA,
      name,
      email: `${randomUUID().slice(0, 8)}@teste.local`,
      agencyRole,
      passwordHash: 'hash',
    },
  });
  if (role) {
    await db.locationUser.create({
      data: { locationId: location ?? ids.locationA1, userId: user.id, agencyId: ids.agencyA, role },
    });
  }
  return user.id;
}

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  await redis.flushdb();
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
  Object.assign(process.env, testEnv());
  worker = await createWorker();
  await whenRedisReady(worker.get(REDIS));
  mailQueue = worker.get<Queue<MailJob>>(getQueueToken(MAIL_QUEUE));
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await redis.flushdb();
  ids = await seedTenants(db);
  editor = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  manager = await addUser('Social Media', 'MEMBER', 'MANAGER');
  owner = await addUser('Dona da Agência', 'OWNER');
  otherManager = await addUser('Outra Social Media', 'MEMBER', 'MANAGER', ids.locationA2);
  const grant = await db.socialGrant.create({
    data: {
      locationId: ids.locationA1,
      authProvider: 'META_FACEBOOK',
      externalUserId: `pessoa-${randomUUID()}`,
      status: 'ACTIVE',
      accessTokenEnc: cipher.encrypt('token-do-grant'),
      scopes: ['escopo'],
      createdByUserId: manager,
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

describe('[NOT-02] aprovação interna', () => {
  it('[NOT-02.1] EDITOR envia para aprovação: avisa quem pode aprovar, menos quem agiu', async () => {
    await setMode('INTERNAL');
    const { postId } = await seedPost();
    const res = await act(editor, postId, { action: 'SUBMIT' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    const rows = await notifications();
    expect(rows.map((n) => n.kind)).toEqual(['APPROVAL_REQUESTED', 'APPROVAL_REQUESTED']);
    expect(rows.map((n) => n.userId).sort()).toEqual([manager, owner].sort());
    const [event] = await db.postApprovalEvent.findMany({ where: { postId } });
    expect(rows[0]).toMatchObject({
      locationId: ids.locationA1,
      dedupeKey: `approval-event:${event!.id}:${rows[0]!.userId}`,
      data: { postId, actorName: 'Editor A' },
    });
  });

  it('[NOT-02.2] pedir ajuste e aprovar avisam o autor e quem enviou, com o trecho do comentário', async () => {
    await setMode('INTERNAL');
    const { postId } = await seedPost();
    await act(editor, postId, { action: 'SUBMIT' });
    const comment = `Trocar a foto. ${'x'.repeat(300)} contato@cliente.com`;
    const changes = await act(manager, postId, { action: 'REQUEST_CHANGES', comment });
    expect(changes.status, JSON.stringify(changes.body)).toBe(200);
    const [asked] = await notifications({ kind: 'APPROVAL_CHANGES_REQUESTED' });
    expect(asked).toMatchObject({ userId: editor, data: { postId, actorName: 'Social Media' } });
    const excerpt = (asked!.data as { excerpt: string }).excerpt;
    expect(excerpt.length).toBeLessThanOrEqual(140);
    expect(excerpt.startsWith('Trocar a foto.')).toBe(true);
    expect(JSON.stringify(asked!.data)).not.toContain('@');

    await act(editor, postId, { action: 'SUBMIT' });
    // O OWNER aprova: o MANAGER não é autor nem enviou; o EDITOR recebe.
    const ok = await api()
      .post(`${base()}/posts/${postId}/approval`)
      .set('Authorization', bearer(owner, 'OWNER'))
      .send({
        action: 'APPROVE',
        version: (await db.post.findUniqueOrThrow({ where: { id: postId } })).version,
      });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await recipientsOf('APPROVAL_APPROVED')).toEqual([editor]);
    expect(await recipientsOf('APPROVAL_CHANGES_REQUESTED')).toEqual([editor]);
  });

  it('[NOT-02.2] quem agiu e também é o autor não recebe o aviso do próprio ato', async () => {
    await setMode('INTERNAL');
    const post = await db.post.create({
      data: {
        locationId: ids.locationA1,
        caption: 'Do manager',
        createdBy: manager,
        approvalStatus: 'PENDING_INTERNAL',
      },
    });
    const res = await act(manager, post.id, { action: 'APPROVE' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await notifications()).toEqual([]);
  });

  it('[NOT-02.5] aprovar ao agendar, reinício pela edição e ocorrência de série não notificam', async () => {
    await setMode('INTERNAL');
    const { postId } = await seedPost();
    const scheduled = await api()
      .post(`${base()}/posts/${postId}/schedule`)
      .set('Authorization', bearer(manager))
      .send({ at: new Date(Date.now() + 2 * 60 * MINUTE).toISOString() });
    expect(scheduled.status, JSON.stringify(scheduled.body)).toBe(200);
    expect(scheduled.body.approvalStatus).toBe('APPROVED');

    // Rascunho aprovado editado pelo EDITOR: o reinício é do sistema.
    const approved = await seedPost('APPROVED');
    const edit = await api()
      .patch(`${base()}/posts/${approved.postId}`)
      .set('Authorization', bearer(editor))
      .send({
        version: (await db.post.findUniqueOrThrow({ where: { id: approved.postId } })).version,
        caption: 'Nova',
      });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(edit.body.approvalStatus).toBe('PENDING_INTERNAL');

    const occurrence = await db.post.create({
      data: { locationId: ids.locationA1, caption: 'Ocorrência', createdBy: editor },
    });
    const prisma = app.get(AppPrismaService);
    await inTenant(() =>
      prisma.tenantTransaction((tx) =>
        startOccurrenceApproval(tx, app.get(AuditService), ids.locationA1, occurrence.id),
      ),
    );
    expect((await db.post.findUniqueOrThrow({ where: { id: occurrence.id } })).approvalStatus).toBe(
      'PENDING_INTERNAL',
    );
    expect(await notifications()).toEqual([]);
  });

  it('[NOT-02.5] enviar ao cliente não notifica a equipe', async () => {
    await setMode('CLIENT');
    const { postId } = await seedPost();
    const res = await act(manager, postId, { action: 'SEND_TO_CLIENT' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await notifications()).toEqual([]);
  });

  it('[NOT-NF2] falha ao notificar não desfaz a decisão', async () => {
    await setMode('INTERNAL');
    const { postId } = await seedPost();
    vi.spyOn(app.get(NotificationsService), 'notify').mockRejectedValue(new Error('banco fora'));
    const res = await act(editor, postId, { action: 'SUBMIT' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await db.post.findUniqueOrThrow({ where: { id: postId } })).approvalStatus).toBe(
      'PENDING_INTERNAL',
    );
  });
});

describe('[NOT-02.3] decisões do cliente pelo link', () => {
  async function createLink() {
    const res = await api().post(`${base()}/approval-links`).set('Authorization', bearer(manager)).send({
      fromDate: '2027-05-01',
      toDate: '2027-05-31',
      clientName: 'Dra. Ana',
      expiresInDays: 7,
      includePosts: false,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return { token: (res.body.url as string).split('#')[1]!, linkId: res.body.link.id as string };
  }
  const decide = async (
    token: string,
    postId: string,
    decision: 'APPROVE' | 'REQUEST_CHANGES',
    comment?: string,
  ) => {
    const { version } = await db.post.findUniqueOrThrow({ where: { id: postId } });
    const res = await api()
      .post('/api/v1/approval-links/decisions')
      .send({ token, postId, version, decision, ...(comment && { comment }) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  const digestJobs = async () =>
    (await mailQueue.getDelayed()).filter((j) => j.name === CLIENT_DECISIONS_DIGEST_JOB);

  it('[NOT-02.3][NOT-04.3] uma notificação por post e pessoa; um resumo por pessoa na janela de 10 min', async () => {
    await setMode('CLIENT');
    const { token, linkId } = await createLink();
    const p1 = await seedPost('PENDING_CLIENT', [{ status: 'DRAFT' }], new Date('2027-05-10T12:30:00Z'));
    const p2 = await seedPost('PENDING_CLIENT', [{ status: 'DRAFT' }], new Date('2027-05-11T12:30:00Z'));
    await decide(token, p1.postId, 'APPROVE');
    await decide(token, p2.postId, 'REQUEST_CHANGES', 'Mudar o texto da chamada');

    // Autor (EDITOR) e quem criou o link (MANAGER), um aviso por post.
    expect(await recipientsOf('CLIENT_APPROVED')).toEqual([editor, manager].sort());
    expect(await recipientsOf('CLIENT_CHANGES_REQUESTED')).toEqual([editor, manager].sort());
    const [changes] = await notifications({ kind: 'CLIENT_CHANGES_REQUESTED' });
    expect(changes!.data).toEqual({
      postId: p2.postId,
      linkId,
      clientName: 'Dra. Ana',
      excerpt: 'Mudar o texto da chamada',
    });

    // Um job por pessoa (jobId fixo da janela), atrasado até o fim da janela.
    let jobs = await digestJobs();
    const windows = new Set((await notifications()).map((n) => digestWindowStart(n.createdAt)));
    expect(jobs).toHaveLength(2 * windows.size);
    expect(new Set(jobs.map((j) => (j.data as unknown as ClientDecisionsDigestJob).userId))).toEqual(
      new Set([editor, manager]),
    );
    for (const job of jobs) {
      expect(job.opts.delay).toBeGreaterThan(0);
      expect(job.opts.delay).toBeLessThanOrEqual(DIGEST_WINDOW_MS + 60_000);
    }

    // O EDITOR desligou o e-mail de Aprovação: só o MANAGER recebe; o sino fica para os dois.
    await disableEmail(editor, ['APPROVAL']);
    const sent = captureMail();
    for (const job of jobs) await worker.get(MailProcessor).process(job);
    expect(sent).toHaveLength(windows.size);
    const managerEmail = (await db.user.findUniqueOrThrow({ where: { id: manager } })).email;
    expect(sent.every((m) => m.to === managerEmail)).toBe(true);
    const all = sent.map((m) => m.text).join('\n');
    expect(all).toContain('Dra. Ana');
    expect(all).toContain('aprovado');
    expect(all).toContain('pediu ajuste ("Mudar o texto da chamada")');
    expect(all).toContain(`/l/${ids.locationA1}/posts/${p1.postId}`);
    expect(all).toContain(`/l/${ids.locationA1}/posts/${p2.postId}`);
    expect(all).toContain(`${TEST_APP_URL}/conta`);

    // Uma nova decisão na mesma janela não cria outro job.
    const p3 = await seedPost('PENDING_CLIENT', [{ status: 'DRAFT' }], new Date('2027-05-12T12:30:00Z'));
    await decide(token, p3.postId, 'APPROVE');
    jobs = await digestJobs();
    const windowsNow = new Set((await notifications()).map((n) => digestWindowStart(n.createdAt)));
    expect(jobs).toHaveLength(2 * windowsNow.size);
  });

  it('[NOT-02.3] o resumo junta numa mensagem só as decisões da janela', async () => {
    await setMode('CLIENT');
    const { token, linkId } = await createLink();
    const p1 = await seedPost('PENDING_CLIENT', [{ status: 'DRAFT' }], new Date('2027-05-10T12:30:00Z'));
    const p2 = await seedPost('PENDING_CLIENT', [{ status: 'DRAFT' }], new Date('2027-05-11T12:30:00Z'));
    await decide(token, p1.postId, 'APPROVE');
    await decide(token, p2.postId, 'APPROVE');
    // Todas as linhas na mesma janela (o teste não depende do minuto em que roda).
    const start = digestWindowStart(new Date());
    await db.notification.updateMany({
      where: { agencyId: ids.agencyA },
      data: { createdAt: new Date(start + 1_000) },
    });
    const sent = captureMail();
    await worker.get(MailProcessor).process({
      id: randomUUID(),
      name: CLIENT_DECISIONS_DIGEST_JOB,
      data: { agencyId: ids.agencyA, locationId: ids.locationA1, linkId, userId: editor, windowStart: start },
    } as unknown as Job<MailJob>);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toContain('2 posts');
    expect(sent[0]!.text.match(/aprovado/g)).toHaveLength(2);
    // A janela seguinte não repete essas decisões.
    await worker.get(MailProcessor).process({
      id: randomUUID(),
      name: CLIENT_DECISIONS_DIGEST_JOB,
      data: {
        agencyId: ids.agencyA,
        locationId: ids.locationA1,
        linkId,
        userId: editor,
        windowStart: start + DIGEST_WINDOW_MS,
      },
    } as unknown as Job<MailJob>);
    expect(sent).toHaveLength(1);
  });
});

describe('[NOT-02.4] retido por falta de aprovação', () => {
  it('[NOT-02.4] avisa o autor e quem pode aprovar, uma vez por post e horário', async () => {
    await setMode('INTERNAL');
    const runAt = new Date(Date.now() - 5_000);
    runAt.setUTCMilliseconds(0);
    const { postId, targets } = await seedPost('PENDING_INTERNAL', [
      { status: 'QUEUED', runAt },
      { status: 'QUEUED', runAt },
    ]);
    await runPublish(targets[0]!.id);
    await runPublish(targets[1]!.id);
    expect(fake.calls.publish).toBe(0);
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: targets[1]!.id } })).holdReason).toBe(
      'APPROVAL_PENDING',
    );

    const rows = await notifications({ kind: 'APPROVAL_HELD' });
    expect(rows.map((n) => n.userId).sort()).toEqual([editor, manager, owner].sort());
    expect(rows[0]!.dedupeKey).toBe(`held:${postId}:${runAt.toISOString()}:${rows[0]!.userId}`);
    expect(rows[0]!.data).toMatchObject({ postId });
    // Ninguém de fora da sub-conta e nenhum outro tipo.
    expect(rows.some((n) => n.userId === otherManager)).toBe(false);
    expect(await notifications()).toHaveLength(3);
  });
});

describe('[NOT-03.1] avisos que já tinham e-mail', () => {
  it('[NOT-03.1][NOT-04.2][NOT-04.3] falha de publicação: sino para os mesmos destinatários; e-mail respeita a preferência', async () => {
    const { postId, targets } = await seedPost('NONE', [{ status: 'FAILED' }]);
    await disableEmail(manager, ['PUBLISHING']);
    const sent = captureMail();
    const job = { agencyId: ids.agencyA, locationId: ids.locationA1, postId };
    await inTenant(() => worker.get(PostFailedMailer).send(job));
    await inTenant(() => worker.get(PostFailedMailer).send(job));

    // Autor (EDITOR) e MANAGER, como o e-mail; o OWNER não recebe este aviso (regra de hoje).
    const rows = await notifications({ kind: 'POST_FAILED' });
    expect(rows.map((n) => n.userId).sort()).toEqual([editor, manager].sort());
    expect(rows[0]).toMatchObject({
      dedupeKey: `post-failed:${targets[0]!.id}:1:${rows[0]!.userId}`,
      data: { postId, targetId: targets[0]!.id, accountName: 'Página da clínica' },
    });
    const editorEmail = (await db.user.findUniqueOrThrow({ where: { id: editor } })).email;
    expect(sent.map((m) => m.to)).toEqual([editorEmail, editorEmail]);
    expect(sent[0]!.text).toContain(`${TEST_APP_URL}/conta`);
  });

  it('[NOT-03.1][NOT-04.2] conta precisa reconectar: sino para MANAGER e OWNER; e-mail de Conexões desligado não sai', async () => {
    await db.socialAccount.update({
      where: { id: accountId },
      data: { status: 'NEEDS_REAUTH', statusReason: 'TOKEN_REVOKED', noticeCycle: 2 },
    });
    await disableEmail(owner, ['CONNECTIONS']);
    const sent = captureMail();
    const job = {
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      accountId,
      kind: 'NEEDS_REAUTH' as const,
    };
    await inTenant(() => worker.get(ConnectionNoticeMailer).send(job));
    await inTenant(() => worker.get(ConnectionNoticeMailer).send(job));

    const rows = await notifications({ kind: 'ACCOUNT_NEEDS_REAUTH' });
    expect(rows.map((n) => n.userId).sort()).toEqual([manager, owner].sort());
    expect(rows[0]).toMatchObject({
      dedupeKey: `account-notice:${accountId}:NEEDS_REAUTH:2:${rows[0]!.userId}`,
      data: { accountId, accountName: 'Página da clínica' },
    });
    const managerEmail = (await db.user.findUniqueOrThrow({ where: { id: manager } })).email;
    expect(sent.map((m) => m.to)).toEqual([managerEmail, managerEmail]);
  });

  it('[NOT-03.1] conta perto de vencer: ACCOUNT_EXPIRING com os dias', async () => {
    const { grantId } = await db.socialAccount.findUniqueOrThrow({ where: { id: accountId } });
    await db.socialGrant.update({
      where: { id: grantId! },
      data: { reauthAt: new Date(Date.now() + 7 * DAY - MINUTE) },
    });
    captureMail();
    await inTenant(() =>
      worker
        .get(ConnectionNoticeMailer)
        .send({ agencyId: ids.agencyA, locationId: ids.locationA1, accountId, kind: 'EXPIRY_7D' }),
    );
    const rows = await notifications({ kind: 'ACCOUNT_EXPIRING' });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.data).toMatchObject({
      accountId,
      accountName: 'Página da clínica',
      days: expect.any(Number),
    });
  });

  it('[NOT-03.1][NOT-04.3] contas do convite: sino para quem criou o convite, uma vez por confirmação', async () => {
    const invite = await db.socialConnectInvite.create({
      data: {
        locationId: ids.locationA1,
        tokenHash: randomUUID(),
        platforms: ['FACEBOOK'],
        expiresAt: new Date(Date.now() + DAY),
        createdBy: manager,
      },
    });
    const sent = captureMail();
    const job = {
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      inviteId: invite.id,
      accountIds: [accountId],
    };
    await inTenant(() => worker.get(InviteConnectedMailer).send(job));
    await inTenant(() => worker.get(InviteConnectedMailer).send(job));
    const rows = await notifications({ kind: 'INVITE_ACCOUNTS_CONNECTED' });
    expect(rows.map((n) => n.userId)).toEqual([manager]);
    expect(rows[0]!.data).toEqual({ inviteId: invite.id, count: 1 });
    expect(sent).toHaveLength(2);
    expect(await notifications()).toHaveLength(1);
  });
});

describe('[NOT-03.2] relatório automático que falhou', () => {
  const failingMail = () =>
    vi.spyOn(worker.get(MailAdapter), 'send').mockRejectedValue(new Error('smtp fora'));
  const deliver = (kind: 'AUTO' | 'MANUAL', last: boolean, deliveryId?: string) =>
    inTenant(() =>
      worker.get(ReportDeliveryService).deliver(
        kind === 'AUTO'
          ? { agencyId: ids.agencyA, locationId: ids.locationA1, month: '2026-11', kind }
          : {
              agencyId: ids.agencyA,
              locationId: ids.locationA1,
              month: '2026-11',
              kind,
              deliveryId: deliveryId!,
            },
        { number: last ? 3 : 1, last },
      ),
    ).catch(() => undefined);

  beforeEach(async () => {
    await db.reportSettings.create({
      data: {
        locationId: ids.locationA1,
        enabled: true,
        recipients: ['cliente@teste.local'],
        updatedBy: manager,
      },
    });
  });

  it('[NOT-03.2] só a última tentativa do automático notifica MANAGER e OWNER; o manual não', async () => {
    failingMail();
    await deliver('AUTO', false);
    expect(await notifications()).toEqual([]);
    await deliver('AUTO', true);
    const rows = await notifications({ kind: 'REPORT_FAILED' });
    expect(rows.map((n) => n.userId).sort()).toEqual([manager, owner].sort());
    const delivery = await db.reportDelivery.findFirstOrThrow({
      where: { locationId: ids.locationA1, kind: 'AUTO' },
    });
    expect(delivery.status).toBe('FAILED');
    expect(rows[0]).toMatchObject({
      dedupeKey: `report-failed:${delivery.id}:${rows[0]!.userId}`,
      data: { deliveryId: delivery.id, month: '2026-11' },
    });
    // Job repetido depois de FAILED: nada novo.
    await deliver('AUTO', true);
    expect(await notifications()).toHaveLength(2);

    const manual = await db.reportDelivery.create({
      data: {
        locationId: ids.locationA1,
        month: new Date('2026-11-01'),
        kind: 'MANUAL',
        status: 'PENDING',
        requestedBy: manager,
        recipientsCount: 0,
      },
    });
    await deliver('MANUAL', true, manual.id);
    expect((await db.reportDelivery.findUniqueOrThrow({ where: { id: manual.id } })).status).toBe('FAILED');
    expect(await notifications()).toHaveLength(2);
  });
});
