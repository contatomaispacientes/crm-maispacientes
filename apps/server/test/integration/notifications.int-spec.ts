/**
 * Núcleo das notificações (spec 09, tarefa 3), com Postgres, RLS e Redis reais: `notify`, e-mail,
 * rotas de `/me` (sino e preferências), limpeza de 90 dias e volume (NOT-NF1).
 */
import { randomUUID } from 'node:crypto';
import type { NotificationListResponse, NotificationPreferencesDto } from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import { type INestApplication, type INestApplicationContext, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Job, Queue } from 'bullmq';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createScheduler, createWorker } from '../../src/app/bootstrap';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { MailAdapter, type MailMessage } from '../../src/integrations/mail/mail.adapter';
import {
  cleanupJobId,
  NOTIFICATION_EMAIL_JOB,
  NOTIFICATIONS_CLEANUP_JOB,
  NOTIFICATIONS_QUEUE,
  type NotificationsJob,
} from '../../src/modules/notifications/notifications-queue';
import { NotificationsProcessor } from '../../src/modules/notifications/notifications.processor';
import {
  NOTIFICATION_EMAIL_KINDS,
  NotificationsService,
} from '../../src/modules/notifications/notifications.service';
import { NotificationsCleanupSweepService } from '../../src/modules/scheduling/notifications-cleanup-sweep';
import { LOCK_KEY } from '../../src/modules/scheduling/scheduler-keys';
import { RecipientsService } from '../../src/modules/users/recipients.service';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_APP_URL, TEST_JWT_SECRET, testEnv } from '../test-api';

let app: INestApplication;
let worker: INestApplicationContext;
let scheduler: INestApplicationContext;
let redis: Redis;
let db: PrismaClient;
let queue: Queue<NotificationsJob>;
let ids: TenantFixture;
let owner: string;
let manager: string;
let editor: string;
const sent: MailMessage[] = [];

const DAY = 86_400_000;
type Role = 'OWNER' | 'ADMIN' | 'MEMBER';

const tokenOf = (sub: string, agencyId: string, agencyRole: Role) =>
  new JwtService().sign(
    { sub, agencyId, agencyRole, scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );

const http = () => request(app.getHttpServer());
const as = (token: string) => ({
  get: (path: string, query: Record<string, string> = {}) =>
    http().get(`/api/v1${path}`).set('Authorization', `Bearer ${token}`).query(query),
  post: (path: string) => http().post(`/api/v1${path}`).set('Authorization', `Bearer ${token}`),
  put: (path: string, body: object) =>
    http().put(`/api/v1${path}`).set('Authorization', `Bearer ${token}`).send(body),
});
const ownerApi = () => as(tokenOf(owner, ids.agencyA, 'OWNER'));
const editorApi = () => as(tokenOf(editor, ids.agencyA, 'MEMBER'));

async function newUser(
  agencyId: string,
  agencyRole: Role,
  opts: { role?: 'MANAGER' | 'EDITOR' | 'VIEWER'; locationId?: string; active?: boolean } = {},
) {
  const user = await db.user.create({
    data: {
      agencyId,
      name: `Pessoa ${randomUUID().slice(0, 8)}`,
      email: `${randomUUID()}@teste.local`,
      agencyRole,
      active: opts.active ?? true,
      passwordHash: 'hash',
    },
  });
  if (opts.role && opts.locationId) {
    await db.locationUser.create({
      data: { locationId: opts.locationId, userId: user.id, agencyId, role: opts.role },
    });
  }
  return user.id;
}

/** Notificações gravadas direto no banco (rotas e limpeza). */
async function seedNotifications(
  userId: string,
  locationId: string,
  count: number,
  {
    agencyId = ids.agencyA,
    start = Date.now(),
    read = () => false,
  }: { agencyId?: string; start?: number; read?: (i: number) => boolean } = {},
) {
  const rows = Array.from({ length: count }, (_, i) => ({
    id: randomUUID(),
    agencyId,
    userId,
    locationId,
    kind: 'APPROVAL_REQUESTED' as const,
    data: { postId: randomUUID(), actorName: 'Ana' },
    dedupeKey: `seed:${randomUUID()}`,
    readAt: read(i) ? new Date(start - i * 1000) : null,
    createdAt: new Date(start - i * 1000),
  }));
  for (let i = 0; i < rows.length; i += 5_000) {
    await db.notification.createMany({ data: rows.slice(i, i + 5_000) });
  }
  return rows.map((r) => r.id);
}

const event = (over: Partial<Parameters<NotificationsService['notify']>[0]> = {}) => ({
  agencyId: ids.agencyA,
  locationId: ids.locationA1,
  kind: 'APPROVAL_REQUESTED' as const,
  recipients: [owner, manager],
  excludeUserId: editor,
  dedupeKey: `approval-event:${randomUUID()}`,
  data: { postId: randomUUID(), actorName: 'Editor A' },
  ...over,
});
const notify = (e: Parameters<NotificationsService['notify']>[0]) => app.get(NotificationsService).notify(e);

const emailJobs = async () =>
  (await queue.getJobs(['waiting', 'delayed', 'prioritized'])).filter(
    (j) => j.name === NOTIFICATION_EMAIL_JOB,
  );

/** Roda o job como o worker faria (contexto do tenant do payload). */
const run = (job: Job<NotificationsJob>) => worker.get(NotificationsProcessor).process(job);

/** Tudo o que os loggers do Nest receberam, como texto. */
function captureLogs() {
  const calls: unknown[] = [];
  for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
    vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void calls.push(args));
  }
  return () => JSON.stringify(calls);
}

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  await redis.flushdb();
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
  Object.assign(process.env, testEnv());
  worker = await createWorker();
  // O consumidor real fica parado: os jobs rodam pela mão do teste.
  await worker.get(NotificationsProcessor).worker.close();
  await redis.set(LOCK_KEY, 'outra-instancia', 'PX', 30 * 60_000);
  scheduler = await createScheduler();
  queue = app.get<Queue<NotificationsJob>>(getQueueToken(NOTIFICATIONS_QUEUE));
});

beforeEach(async () => {
  vi.restoreAllMocks();
  const keep = await redis.get(LOCK_KEY);
  await redis.flushdb();
  if (keep) await redis.set(LOCK_KEY, keep, 'PX', 30 * 60_000);
  await queue.obliterate({ force: true });
  sent.length = 0;
  vi.spyOn(worker.get(MailAdapter), 'send').mockImplementation(async (m) => void sent.push(m));
  ids = await seedTenants(db);
  editor = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  owner = await newUser(ids.agencyA, 'OWNER');
  manager = await newUser(ids.agencyA, 'MEMBER', { role: 'MANAGER', locationId: ids.locationA1 });
});

afterAll(async () => {
  await queue.obliterate({ force: true });
  await scheduler.close();
  await worker.close();
  await app.close();
  await redis.del(LOCK_KEY);
  redis.disconnect();
  await db.$disconnect();
});

describe('[NOT-04] notify', () => {
  it('[NOT-04.3][NOT-02.1] uma linha por pessoa, sem quem fez a ação; e-mail só para a linha nova', async () => {
    const e = event({ recipients: [owner, manager, editor, owner] });
    await notify(e);
    const rows = await db.notification.findMany({ where: { dedupeKey: { startsWith: e.dedupeKey } } });
    expect(rows.map((r) => r.userId).sort()).toEqual([owner, manager].sort());
    for (const row of rows) {
      expect(row.dedupeKey).toBe(`${e.dedupeKey}:${row.userId}`);
      expect(row).toMatchObject({ agencyId: ids.agencyA, locationId: ids.locationA1, readAt: null });
    }
    const jobs = await emailJobs();
    expect(jobs.map((j) => j.id).sort()).toEqual(rows.map((r) => r.id).sort());
    expect(jobs[0]!.data).toEqual({
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      notificationId: jobs[0]!.id,
    });

    // O mesmo evento de novo (job repetido): nada novo, nem linha nem e-mail.
    await queue.obliterate({ force: true });
    await notify(e);
    expect(await db.notification.count({ where: { dedupeKey: { startsWith: e.dedupeKey } } })).toBe(2);
    expect(await emailJobs()).toHaveLength(0);
  });

  it('[NOT-04.2] grupo desligado: a notificação é gravada, o e-mail não', async () => {
    await db.notificationPreference.create({
      data: { userId: owner, agencyId: ids.agencyA, emailDisabled: ['APPROVAL'] },
    });
    const e = event();
    await notify(e);
    const rows = await db.notification.findMany({ where: { dedupeKey: { startsWith: e.dedupeKey } } });
    expect(rows).toHaveLength(2);
    const jobs = await emailJobs();
    expect(jobs.map((j) => j.id)).toEqual([rows.find((r) => r.userId === manager)!.id]);
    // Outro grupo continua ligado para a mesma pessoa.
    await notify(
      event({
        kind: 'REPORT_FAILED',
        recipients: [owner],
        data: { deliveryId: randomUUID(), month: '2026-11' },
      }),
    );
    expect(await emailJobs()).toHaveLength(2);
  });

  it('[NOT-05.2] pessoa inativa ou de outra agência não recebe', async () => {
    const inactive = await newUser(ids.agencyA, 'ADMIN', { active: false });
    const otherAgency = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationB1 } }))
      .userId;
    const e = event({ recipients: [inactive, otherAgency, manager] });
    await notify(e);
    const rows = await db.notification.findMany({ where: { dedupeKey: { startsWith: e.dedupeKey } } });
    expect(rows.map((r) => r.userId)).toEqual([manager]);
  });

  it('[NOT-05.4] e-mail num nome ou trecho vira [e-mail]: a notificação não se perde', async () => {
    const postId = randomUUID();
    await notify(
      event({
        kind: 'APPROVAL_CHANGES_REQUESTED',
        data: { postId, actorName: 'ana@clinica.example', excerpt: 'Fale com joao@clinica.example' },
      }),
    );
    const rows = await db.notification.findMany({ where: { userId: { in: [owner, manager] } } });
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows.map((r) => r.data))).not.toContain('@');
    expect(rows[0]!.data).toEqual({ postId, actorName: '[e-mail]', excerpt: 'Fale com [e-mail]' });
  });

  it('[NOT-NF2][NOT-05.4] falha é engolida e logada só com ids; data fora do schema é recusada', async () => {
    const logs = captureLogs();
    // Sub-conta de outra agência: a FK composta recusa a gravação.
    await expect(notify(event({ locationId: ids.locationB1 }))).resolves.toBeUndefined();
    await expect(
      notify(event({ data: { postId: randomUUID(), actorName: 'Ana', token: 'segredo' } as never })),
    ).resolves.toBeUndefined();
    expect(await db.notification.count({ where: { userId: { in: [owner, manager] } } })).toBe(0);
    expect(await emailJobs()).toHaveLength(0);
    const text = logs();
    expect(text).toContain('notification_failed');
    expect(text).not.toContain('@');
    expect(text).not.toContain('segredo');
  });

  it('[NOT-04.3] só os tipos de NOTIFICATION_EMAIL_KINDS enfileiram notification-email (sem duplicar resumo e e-mails antigos)', async () => {
    expect([...NOTIFICATION_EMAIL_KINDS].sort()).toEqual(
      [
        'APPROVAL_APPROVED',
        'APPROVAL_CHANGES_REQUESTED',
        'APPROVAL_HELD',
        'APPROVAL_REQUESTED',
        'REPORT_FAILED',
        'NO_POSTS_SCHEDULED',
        'ENGAGEMENT_DROP',
        'GOALS_BEHIND',
      ].sort(),
    );
    const postId = randomUUID();
    const others = [
      event({ kind: 'CLIENT_APPROVED', data: { postId, linkId: randomUUID(), clientName: null } }),
      event({
        kind: 'POST_FAILED',
        data: { postId, targetId: randomUUID(), accountName: 'Página' },
      }),
      event({ kind: 'ACCOUNT_NEEDS_REAUTH', data: { accountId: randomUUID(), accountName: 'Página' } }),
      event({ kind: 'ACCOUNT_EXPIRING', data: { accountId: randomUUID(), accountName: 'Página', days: 7 } }),
      event({ kind: 'INVITE_ACCOUNTS_CONNECTED', data: { inviteId: randomUUID(), count: 2 } }),
    ];
    for (const e of others) await notify(e);
    expect(await db.notification.count({ where: { userId: { in: [owner, manager] } } })).toBe(10);
    expect(await emailJobs()).toHaveLength(0);
    await notify(event({ kind: 'APPROVAL_HELD', data: { postId, targetId: randomUUID() } }));
    expect(await emailJobs()).toHaveLength(2);
  });

  it('[NOT-04.2] emailEnabled: sem linha tudo ligado; desligado por grupo', async () => {
    const service = app.get(NotificationsService);
    expect(await service.emailEnabled(ids.agencyA, owner, 'PUBLISHING')).toBe(true);
    await db.notificationPreference.create({
      data: { userId: owner, agencyId: ids.agencyA, emailDisabled: ['PUBLISHING', 'CONNECTIONS'] },
    });
    expect(await service.emailEnabled(ids.agencyA, owner, 'PUBLISHING')).toBe(false);
    expect(await service.emailEnabled(ids.agencyA, owner, 'CONNECTIONS')).toBe(false);
    expect(await service.emailEnabled(ids.agencyA, owner, 'APPROVAL')).toBe(true);
    // A preferência de outra agência não vale (RLS de agência).
    expect(await service.emailEnabled(ids.agencyB, owner, 'PUBLISHING')).toBe(true);
  });
});

describe('[NOT-04] e-mail de uma notificação', () => {
  it('[NOT-04.4][NOT-05.4] título do shared, sub-conta, link para o destino e rodapé com Minha conta; logs sem e-mail', async () => {
    const postId = randomUUID();
    await notify(
      event({
        kind: 'APPROVAL_CHANGES_REQUESTED',
        recipients: [manager],
        data: { postId, actorName: 'Dona Ana', excerpt: 'Trocar a foto' },
      }),
    );
    const [job] = await emailJobs();
    const logs = captureLogs();
    expect(await run(job!)).toEqual({ sent: true });
    expect(sent).toHaveLength(1);
    const user = await db.user.findUniqueOrThrow({ where: { id: manager } });
    expect(sent[0]!.to).toBe(user.email);
    expect(sent[0]!.subject).toBe('Dona Ana pediu ajuste num post · Clínica A1');
    expect(sent[0]!.text).toContain('Trocar a foto');
    expect(sent[0]!.text).toContain(`${TEST_APP_URL}/l/${ids.locationA1}/posts/${postId}`);
    expect(sent[0]!.text).toContain(`${TEST_APP_URL}/conta`);
    expect(sent[0]!.html).toContain(`href="${TEST_APP_URL}/conta"`);
    expect(logs()).not.toContain('@');
  });

  it('[NOT-04.2][NOT-01.6] desligou o grupo, perdeu o acesso ou a notificação sumiu: o job não manda', async () => {
    await notify(event({ recipients: [owner, manager] }));
    const jobs = await emailJobs();
    expect(jobs).toHaveLength(2);
    await db.notificationPreference.create({
      data: { userId: owner, agencyId: ids.agencyA, emailDisabled: ['APPROVAL'] },
    });
    await db.locationUser.delete({
      where: { locationId_userId: { locationId: ids.locationA1, userId: manager } },
    });
    for (const job of jobs) expect(await run(job)).toEqual({ sent: false });
    await db.notification.deleteMany({ where: { id: { in: jobs.map((j) => j.id!) } } });
    for (const job of jobs) expect(await run(job)).toEqual({ sent: false });
    expect(sent).toHaveLength(0);
  });

  it('[NOT-05.4] o job recusa payload com campo a mais', async () => {
    await notify(event({ recipients: [manager] }));
    const [job] = await emailJobs();
    const bad = {
      id: job!.id,
      name: job!.name,
      data: { ...job!.data, to: 'x@y.example' },
    } as unknown as Job<NotificationsJob>;
    await expect(run(bad)).rejects.toThrow();
    expect(sent).toHaveLength(0);
  });
});

describe('[NOT-02] destinatários', () => {
  it('[NOT-02.1] approvers: MANAGER ativo e OWNER/ADMIN ativos com senha', async () => {
    const admin = await newUser(ids.agencyA, 'ADMIN');
    await newUser(ids.agencyA, 'MEMBER', { role: 'MANAGER', locationId: ids.locationA2 });
    await newUser(ids.agencyA, 'ADMIN', { active: false });
    await db.user.create({
      data: {
        agencyId: ids.agencyA,
        name: 'Sem senha',
        email: `${randomUUID()}@teste.local`,
        agencyRole: 'OWNER',
      },
    });
    const got = (await app.get(RecipientsService).approvers(ids.agencyA, ids.locationA1)).map(
      (r) => r.userId,
    );
    expect(got.sort()).toEqual([owner, manager, admin].sort());
  });

  it('[NOT-02.2] postStakeholders: autor e quem fez o último SUBMIT, com acesso; linkCreator', async () => {
    const post = await db.post.create({
      data: { locationId: ids.locationA1, caption: 'x', createdBy: editor },
    });
    const service = app.get(RecipientsService);
    const recipients = {
      postStakeholders: async (...args: [string, string, string]) =>
        (await service.postStakeholders(...args)).map((r) => r.userId),
      linkCreator: async (...args: [string, string, string]) =>
        (await service.linkCreator(...args)).map((r) => r.userId),
    };
    expect(await recipients.postStakeholders(ids.agencyA, ids.locationA1, post.id)).toEqual([editor]);
    await db.postApprovalEvent.create({
      data: {
        postId: post.id,
        locationId: ids.locationA1,
        action: 'SUBMIT',
        fromStatus: 'NONE',
        toStatus: 'PENDING_INTERNAL',
        postVersion: 1,
        userId: manager,
      },
    });
    expect((await recipients.postStakeholders(ids.agencyA, ids.locationA1, post.id)).sort()).toEqual(
      [editor, manager].sort(),
    );
    // O autor perdeu o acesso: sai.
    await db.locationUser.delete({
      where: { locationId_userId: { locationId: ids.locationA1, userId: editor } },
    });
    expect(await recipients.postStakeholders(ids.agencyA, ids.locationA1, post.id)).toEqual([manager]);
    // Post de outra sub-conta: ninguém.
    expect(await recipients.postStakeholders(ids.agencyA, ids.locationA2, post.id)).toEqual([]);

    const link = await db.approvalLink.create({
      data: {
        locationId: ids.locationA1,
        tokenHash: randomUUID(),
        tokenHint: 'abcd',
        fromDate: new Date('2026-12-01'),
        toDate: new Date('2026-12-31'),
        expiresAt: new Date(Date.now() + DAY),
        createdBy: owner,
      },
    });
    expect(await recipients.linkCreator(ids.agencyA, ids.locationA1, link.id)).toEqual([owner]);
    expect(await recipients.linkCreator(ids.agencyA, ids.locationA2, link.id)).toEqual([]);
  });
});

describe('[NOT-01] rotas de /me', () => {
  it('[NOT-01.2][NOT-01.5] lista por cursor, mais recentes primeiro, e filtro de não lidas', async () => {
    const seeded = await seedNotifications(owner, ids.locationA1, 25, { read: (i) => i % 2 === 1 });
    const pages: string[][] = [];
    let cursor: string | undefined;
    do {
      const res = await ownerApi().get('/me/notifications', { limit: '10', ...(cursor && { cursor }) });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const body = res.body as NotificationListResponse;
      pages.push(body.items.map((i) => i.id));
      cursor = body.nextCursor ?? undefined;
    } while (cursor);
    expect(pages.map((p) => p.length)).toEqual([10, 10, 5]);
    expect(pages.flat()).toEqual(seeded);

    const first = (await ownerApi().get('/me/notifications')).body as NotificationListResponse;
    expect(first.items).toHaveLength(20);
    expect(first.items[0]).toEqual({
      id: seeded[0],
      kind: 'APPROVAL_REQUESTED',
      locationId: ids.locationA1,
      locationName: 'Clínica A1',
      data: expect.objectContaining({ actorName: 'Ana' }),
      readAt: null,
      createdAt: expect.any(String),
    });

    const unread = (await ownerApi().get('/me/notifications', { unread: 'true', limit: '50' }))
      .body as NotificationListResponse;
    expect(unread.items.map((i) => i.id)).toEqual(seeded.filter((_, i) => i % 2 === 0));
    expect(unread.nextCursor).toBeNull();
  });

  it('[NOT-01.1] contagem de não lidas', async () => {
    await seedNotifications(owner, ids.locationA1, 7, { read: (i) => i < 2 });
    const res = await ownerApi().get('/me/notifications/unread-count');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ count: 5 });
  });

  it('[NOT-01.3][NOT-01.4][NOT-05.1] marcar uma, marcar todas; de outra pessoa → 404', async () => {
    const mine = await seedNotifications(owner, ids.locationA1, 3);
    const others = await seedNotifications(manager, ids.locationA1, 2);
    expect((await ownerApi().post(`/me/notifications/${mine[0]}/read`)).status).toBe(204);
    // De novo: segue 204 e não muda o horário.
    const readAt = (await db.notification.findUniqueOrThrow({ where: { id: mine[0]! } })).readAt;
    expect(readAt).not.toBeNull();
    expect((await ownerApi().post(`/me/notifications/${mine[0]}/read`)).status).toBe(204);
    expect((await db.notification.findUniqueOrThrow({ where: { id: mine[0]! } })).readAt).toEqual(readAt);
    expect((await ownerApi().get('/me/notifications/unread-count')).body).toEqual({ count: 2 });

    for (const id of [others[0]!, randomUUID()]) {
      const res = await ownerApi().post(`/me/notifications/${id}/read`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOTIFICATION_NOT_FOUND');
    }
    expect(await db.notification.count({ where: { id: { in: others }, readAt: { not: null } } })).toBe(0);

    expect((await ownerApi().post('/me/notifications/read-all')).status).toBe(204);
    expect((await ownerApi().get('/me/notifications/unread-count')).body).toEqual({ count: 0 });
    expect(await db.notification.count({ where: { id: { in: others }, readAt: null } })).toBe(2);
  });

  it('[NOT-01.6][NOT-05.2] sub-conta sem acesso ou arquivada some da lista, da contagem e do marcar', async () => {
    const a1 = await seedNotifications(editor, ids.locationA1, 2);
    // Notificações antigas de uma sub-conta a que o EDITOR não tem mais acesso.
    const a2 = await seedNotifications(editor, ids.locationA2, 3);
    const list = (await editorApi().get('/me/notifications')).body as NotificationListResponse;
    expect(list.items.map((i) => i.id).sort()).toEqual([...a1].sort());
    expect((await editorApi().get('/me/notifications/unread-count')).body).toEqual({ count: 2 });
    expect((await editorApi().post(`/me/notifications/${a2[0]}/read`)).status).toBe(404);
    expect((await editorApi().post('/me/notifications/read-all')).status).toBe(204);
    expect(await db.notification.count({ where: { id: { in: a2 }, readAt: null } })).toBe(3);

    // Volta a ter acesso: reaparecem.
    await db.locationUser.create({
      data: { locationId: ids.locationA2, userId: editor, agencyId: ids.agencyA, role: 'VIEWER' },
    });
    expect((await editorApi().get('/me/notifications/unread-count')).body).toEqual({ count: 3 });

    // OWNER vê todas as ativas; a arquivada some.
    await seedNotifications(owner, ids.locationA1, 1);
    await seedNotifications(owner, ids.locationA2, 1);
    expect((await ownerApi().get('/me/notifications/unread-count')).body).toEqual({ count: 2 });
    await db.location.update({ where: { id: ids.locationA2 }, data: { status: 'ARCHIVED' } });
    expect((await ownerApi().get('/me/notifications/unread-count')).body).toEqual({ count: 1 });
  });

  it('[NOT-05.1][NOT-05.2] outra agência não vê, não conta nem marca', async () => {
    const mine = await seedNotifications(owner, ids.locationA1, 2);
    const ownerB = await newUser(ids.agencyB, 'OWNER');
    const api = as(tokenOf(ownerB, ids.agencyB, 'OWNER'));
    expect(((await api.get('/me/notifications')).body as NotificationListResponse).items).toEqual([]);
    expect((await api.get('/me/notifications/unread-count')).body).toEqual({ count: 0 });
    expect((await api.post(`/me/notifications/${mine[0]}/read`)).status).toBe(404);
    expect((await api.post('/me/notifications/read-all')).status).toBe(204);
    expect(await db.notification.count({ where: { id: { in: mine }, readAt: null } })).toBe(2);
    // Token com a pessoa da agência A, mas assinado para a B: o RLS de agência não deixa passar.
    const forged = as(tokenOf(owner, ids.agencyB, 'OWNER'));
    expect((await forged.get('/me/notifications/unread-count')).body).toEqual({ count: 0 });
  });

  it('[NOT-04.1] preferências: padrão tudo ligado, PUT grava, audita e valida', async () => {
    expect((await ownerApi().get('/me/notification-preferences')).body).toEqual({ emailDisabled: [] });
    const res = await ownerApi().put('/me/notification-preferences', {
      emailDisabled: ['REPORTS', 'APPROVAL'],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body as NotificationPreferencesDto).toEqual({ emailDisabled: ['APPROVAL', 'REPORTS'] });
    expect((await ownerApi().get('/me/notification-preferences')).body).toEqual({
      emailDisabled: ['APPROVAL', 'REPORTS'],
    });
    const audit = await db.auditLog.findFirstOrThrow({
      where: { agencyId: ids.agencyA, action: 'user.notification_preferences_updated', entityId: owner },
    });
    expect(audit).toMatchObject({ userId: owner, locationId: null, entity: 'user' });
    expect(audit.data).toEqual({
      before: { emailDisabled: [] },
      after: { emailDisabled: ['APPROVAL', 'REPORTS'] },
    });
    expect(JSON.stringify(audit.data)).not.toContain('@');

    for (const body of [
      { emailDisabled: ['APPROVAL', 'APPROVAL'] },
      { emailDisabled: ['EVERYTHING'] },
      { emailDisabled: 'APPROVAL' },
      { emailDisabled: [], userId: manager },
    ]) {
      const bad = await ownerApi().put('/me/notification-preferences', body);
      expect(bad.status, JSON.stringify(body)).toBe(400);
      expect(bad.body.error.code).toBe('VALIDATION_ERROR');
    }
    // Só a própria linha muda.
    expect(await db.notificationPreference.count({ where: { userId: manager } })).toBe(0);
  });

  it('[NOT-05.3] cursor e limite fora do formato → 400', async () => {
    const queries: Array<Record<string, string>> = [
      { cursor: 'abc' },
      { cursor: Buffer.from('2026-01-01T00:00:00.000Z|x').toString('base64url') },
      { limit: '0' },
      { limit: '51' },
      { unread: 'sim' },
      { extra: '1' },
    ];
    for (const query of queries) {
      const res = await ownerApi().get('/me/notifications', query);
      expect(res.status, JSON.stringify(query)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('[NOT-05.3] notifications_read: 120 por minuto; notifications_write: 60, por pessoa', async () => {
    const api = ownerApi();
    for (let i = 0; i < 120; i++) expect((await api.get('/me/notifications/unread-count')).status).toBe(200);
    const limited = await api.get('/me/notifications');
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    // Outra pessoa segue liberada.
    expect((await editorApi().get('/me/notifications/unread-count')).status).toBe(200);

    for (let i = 0; i < 60; i++)
      expect((await editorApi().post('/me/notifications/read-all')).status).toBe(204);
    const write = await editorApi().put('/me/notification-preferences', { emailDisabled: [] });
    expect(write.status).toBe(429);
    expect(write.body.error.code).toBe('RATE_LIMITED');
  });

  it('[NOT-NF1] 10.000 notificações: contagem de não lidas com p95 ≤ 100 ms', async () => {
    await seedNotifications(manager, ids.locationA1, 10_000, { read: (i) => i % 3 === 0 });
    // Estatísticas frescas, como o autovacuum faz em produção: sem elas o plano oscila no CI.
    await db.$executeRaw`ANALYZE notifications`;
    const api = as(tokenOf(manager, ids.agencyA, 'MEMBER'));
    const expected = 10_000 - Math.ceil(10_000 / 3);
    // Aquecimento (conexões, planos).
    for (let i = 0; i < 3; i++)
      expect((await api.get('/me/notifications/unread-count')).body).toEqual({ count: expected });
    const durations: number[] = [];
    for (let i = 0; i < 40; i++) {
      const started = performance.now();
      const res = await api.get('/me/notifications/unread-count');
      durations.push(performance.now() - started);
      expect(res.status).toBe(200);
    }
    durations.sort((a, b) => a - b);
    const p95 = durations[Math.ceil(durations.length * 0.95) - 1]!;
    console.info(`[NOT-NF1] não lidas com 10.000 notificações: p95 ${p95.toFixed(1)} ms`);
    expect(p95, `p95 ${p95.toFixed(1)} ms`).toBeLessThanOrEqual(100);
  }, 120_000);
});

describe('[NOT-01.7] limpeza de 90 dias', () => {
  it('[NOT-01.7] o job da agência apaga só as dela com mais de 90 dias', async () => {
    const now = Date.now();
    const oldA = await seedNotifications(owner, ids.locationA1, 3, { start: now - 91 * DAY });
    const recentA = await seedNotifications(owner, ids.locationA1, 2, { start: now - 89 * DAY });
    const userB = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationB1 } })).userId;
    const oldB = await seedNotifications(userB, ids.locationB1, 2, {
      agencyId: ids.agencyB,
      start: now - 91 * DAY,
    });

    const result = await run({
      id: randomUUID(),
      name: NOTIFICATIONS_CLEANUP_JOB,
      data: { agencyId: ids.agencyA, locationId: null },
    } as Job<NotificationsJob>);
    expect(result).toEqual({ deleted: 3 });
    expect(await db.notification.count({ where: { id: { in: oldA } } })).toBe(0);
    expect(await db.notification.count({ where: { id: { in: recentA } } })).toBe(2);
    expect(await db.notification.count({ where: { id: { in: oldB } } })).toBe(2);
  });

  it('[NOT-01.7] o scheduler enfileira um job por agência, uma vez por dia, a partir das 03:00', async () => {
    const sweep = (now: Date) => scheduler.get(NotificationsCleanupSweepService).runIfDue(now);
    const cleanupJobs = async () =>
      (await queue.getJobs(['waiting', 'delayed'])).filter((j) => j.name === NOTIFICATIONS_CLEANUP_JOB);
    // 02:30 em São Paulo (05:30 UTC): ainda não.
    await sweep(new Date('2030-01-10T05:30:00Z'));
    expect(await cleanupJobs()).toHaveLength(0);
    await sweep(new Date('2030-01-10T06:30:00Z'));
    const jobs = await cleanupJobs();
    const mine = jobs.filter((j) => [ids.agencyA, ids.agencyB].includes(j.data.agencyId));
    expect(mine.map((j) => j.id).sort()).toEqual(
      [cleanupJobId(ids.agencyA, '2030-01-10'), cleanupJobId(ids.agencyB, '2030-01-10')].sort(),
    );
    for (const job of mine) expect(job.data).toEqual({ agencyId: job.data.agencyId, locationId: null });
    expect(await redis.exists('scheduler:notifications-cleanup:2030-01-10')).toBe(1);
    // De novo no mesmo dia: nada novo.
    await queue.obliterate({ force: true });
    await sweep(new Date('2030-01-10T12:00:00Z'));
    expect(await cleanupJobs()).toHaveLength(0);
  });
});
