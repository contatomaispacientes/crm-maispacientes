/**
 * Alertas da spec 13 (tarefa 4), com Postgres, RLS e Redis reais: varredura do scheduler a partir das
 * 09:00 locais (fusos diferentes, hora perdida, sem repetir no dia, 1.000 sub-contas), falha passageira
 * ao notificar, os três alertas (positivo,
 * negativo, mínimo de posts, desligado, dedupe da semana e do mês), destinatários, e-mail com o grupo
 * `ALERTS` das preferências e sub-conta arquivada.
 */
import { randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplicationContext } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import Redis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createScheduler, createWorker } from '../../src/app/bootstrap';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { ALERTS_CHECK_JOB, ALERTS_QUEUE, type AlertsCheckJob } from '../../src/modules/alerts/alerts-queue';
import { AlertsProcessor } from '../../src/modules/alerts/alerts.processor';
import { AlertsService } from '../../src/modules/alerts/alerts.service';
import {
  NOTIFICATION_EMAIL_JOB,
  NOTIFICATIONS_QUEUE,
  type NotificationsJob,
} from '../../src/modules/notifications/notifications-queue';
import { NotificationsProcessor } from '../../src/modules/notifications/notifications.processor';
import type {
  NotificationsService,
  NotifyEvent,
} from '../../src/modules/notifications/notifications.service';
import { AlertsSweepService } from '../../src/modules/scheduling/alerts-sweep';
import { LOCK_KEY } from '../../src/modules/scheduling/scheduler-keys';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { testEnv } from '../test-api';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let worker: INestApplicationContext;
let scheduler: INestApplicationContext;
let redis: Redis;
let db: PrismaClient;
let alertsQueue: Queue<AlertsCheckJob>;
let notificationsQueue: Queue<NotificationsJob>;
let ids: TenantFixture;
let editor: string;
let owner: string;
let manager: string;
let ig: string;

/** Instante em São Paulo (UTC−3, sem horário de verão). */
const sp = (date: string, hour: number, minute = 0) => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, hour + 3, minute));
};

async function newUser(agencyId: string, agencyRole: 'OWNER' | 'ADMIN' | 'MEMBER', role?: 'MANAGER') {
  const user = await db.user.create({
    data: {
      agencyId,
      name: `Pessoa ${randomUUID().slice(0, 8)}`,
      email: `${randomUUID()}@teste.local`,
      agencyRole,
      passwordHash: 'hash',
    },
  });
  if (role) {
    await db.locationUser.create({ data: { locationId: ids.locationA1, userId: user.id, agencyId, role } });
  }
  return user.id;
}

/** Destinos publicados com o último valor coletado (engajamento = curtidas + 1 comentário). */
async function seedPublished(rows: { publishedAt: Date; reach: number; likes: number }[]) {
  const posts = rows.map(() => ({
    id: randomUUID(),
    locationId: ids.locationA1,
    caption: 'Post',
    createdBy: editor,
  }));
  await db.post.createMany({ data: posts });
  const targets = rows.map((r, i) => ({
    id: randomUUID(),
    postId: posts[i]!.id,
    locationId: ids.locationA1,
    accountId: ig,
    platform: 'INSTAGRAM' as const,
    format: 'PHOTO' as const,
    status: 'PUBLISHED' as const,
    runAt: r.publishedAt,
    publishedAt: r.publishedAt,
    externalId: randomUUID(),
  }));
  await db.postTarget.createMany({ data: targets });
  await db.postMetric.createMany({
    data: rows.map((r, i) => ({
      targetId: targets[i]!.id,
      locationId: ids.locationA1,
      stage: 'T24H' as const,
      collectedAt: new Date(r.publishedAt.getTime() + DAY),
      reach: r.reach,
      views: r.reach * 2,
      likes: r.likes,
      comments: 1,
    })),
  });
}

/** `count` posts no mês, com taxa `(likes + 1) ÷ 1.000`. */
const month = (m: string, count: number, likes: number) =>
  seedPublished(
    Array.from({ length: count }, (_, i) => ({
      publishedAt: sp(`${m}-0${(i % 9) + 1}`, 10),
      reach: 1_000,
      likes,
    })),
  );

/** Um destino pendente da sub-conta A1. */
async function seedPending(
  target: { status: 'SCHEDULED' | 'QUEUED' | 'PUBLISHING' | 'RETRYING'; runAt: Date; nextAttemptAt?: Date },
  post: { deletedAt?: Date; isSeriesTemplate?: boolean } = {},
) {
  const postId = randomUUID();
  await db.post.create({
    data: { id: postId, locationId: ids.locationA1, caption: 'Agendado', createdBy: editor, ...post },
  });
  await db.postTarget.create({
    data: {
      postId,
      locationId: ids.locationA1,
      accountId: ig,
      platform: 'INSTAGRAM',
      format: 'PHOTO',
      ...target,
    },
  });
}

async function settings(
  data: Partial<{
    noPostsEnabled: boolean;
    noPostsDays: number;
    engagementDropEnabled: boolean;
    engagementDropPct: number;
    goalsBehindEnabled: boolean;
  }>,
) {
  await db.locationAlertSettings.create({ data: { locationId: ids.locationA1, updatedBy: owner, ...data } });
}

const check = (
  localDate: string,
  now = sp(localDate, 9),
  locationId = ids.locationA1,
  agencyId = ids.agencyA,
) =>
  // Como o processor: no contexto do tenant do job (RLS), com o relógio do teste.
  runInTenant({ agencyId, locationId }, () =>
    worker.get(AlertsService).check({ agencyId, locationId, localDate }, now),
  );

const notificationsOf = (kind: string, locationId = ids.locationA1) =>
  db.notification.findMany({ where: { locationId, kind: kind as never }, orderBy: { createdAt: 'asc' } });

const sweep = (now: Date) => scheduler.get(AlertsSweepService).runIfDue(now);
const jobsFor = async (locationIds: string[]) =>
  (await alertsQueue.getJobs(['waiting', 'delayed', 'prioritized', 'completed', 'failed', 'active'])).filter(
    (j) => locationIds.includes(j.data.locationId),
  );

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  await redis.flushdb();
  Object.assign(process.env, testEnv());
  worker = await createWorker();
  // Os consumidores reais ficam parados: os jobs ficam na fila para o teste conferir.
  await worker.get(AlertsProcessor).worker.close();
  await worker.get(NotificationsProcessor).worker.close();
  await redis.set(LOCK_KEY, 'outra-instancia', 'PX', 30 * 60_000);
  scheduler = await createScheduler();
  alertsQueue = scheduler.get<Queue<AlertsCheckJob>>(getQueueToken(ALERTS_QUEUE));
  notificationsQueue = worker.get<Queue<NotificationsJob>>(getQueueToken(NOTIFICATIONS_QUEUE));
});

beforeEach(async () => {
  const keep = await redis.get(LOCK_KEY);
  await redis.flushdb();
  if (keep) await redis.set(LOCK_KEY, keep, 'PX', 30 * 60_000);
  await alertsQueue.obliterate({ force: true });
  await notificationsQueue.obliterate({ force: true });
  ids = await seedTenants(db);
  editor = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  owner = await newUser(ids.agencyA, 'OWNER');
  manager = await newUser(ids.agencyA, 'MEMBER', 'MANAGER');
  ig = (
    await db.socialAccount.create({
      data: {
        locationId: ids.locationA1,
        platform: 'INSTAGRAM',
        authProvider: 'META_FACEBOOK',
        type: 'INSTAGRAM_BUSINESS',
        externalId: randomUUID(),
        name: 'Conta IG',
        status: 'ACTIVE',
        statusChangedAt: new Date(),
        connectedAt: new Date(),
      },
    })
  ).id;
});

afterAll(async () => {
  await alertsQueue.obliterate({ force: true });
  await notificationsQueue.obliterate({ force: true });
  await scheduler.close();
  await worker.close();
  await redis.del(LOCK_KEY);
  redis.disconnect();
  await db.$disconnect();
});

describe('varredura dos alertas', () => {
  it('[MTA-03.1][MTA-NF2] a partir das 09:00 locais, em fusos diferentes, com o tenant e o dia local', async () => {
    await db.location.update({ where: { id: ids.locationA2 }, data: { timezone: 'Europe/Lisbon' } });
    await db.location.update({ where: { id: ids.locationB1 }, data: { timezone: 'Asia/Tokyo' } });
    const all = [ids.locationA1, ids.locationA2, ids.locationB1];
    const sorted = (rows: AlertsCheckJob[]) =>
      [...rows].sort((a, b) => a.locationId.localeCompare(b.locationId));

    // 11:30 UTC = 08:30 em São Paulo (ainda não), 11:30 em Lisboa e 20:30 em Tóquio.
    await sweep(new Date('2026-11-10T11:30:00Z'));
    let jobs = await jobsFor(all);
    expect(sorted(jobs.map((j) => j.data))).toEqual(
      sorted([
        { agencyId: ids.agencyA, locationId: ids.locationA2, localDate: '2026-11-10' },
        { agencyId: ids.agencyB, locationId: ids.locationB1, localDate: '2026-11-10' },
      ]),
    );
    expect(
      await redis.exists(`scheduler:alerts-sweep:${Math.floor(Date.parse('2026-11-10T11:30:00Z') / HOUR)}`),
    ).toBe(1);

    // 12:00 UTC = 09:00 em São Paulo: entra; Lisboa e Tóquio não se repetem no mesmo dia.
    await sweep(new Date('2026-11-10T12:00:00Z'));
    jobs = await jobsFor(all);
    expect(sorted(jobs.map((j) => j.data))).toEqual(
      sorted([
        { agencyId: ids.agencyA, locationId: ids.locationA1, localDate: '2026-11-10' },
        { agencyId: ids.agencyA, locationId: ids.locationA2, localDate: '2026-11-10' },
        { agencyId: ids.agencyB, locationId: ids.locationB1, localDate: '2026-11-10' },
      ]),
    );
    expect(jobs.find((j) => j.data.locationId === ids.locationA1)!.id).toBe(
      `alerts-${ids.locationA1}-2026-11-10`,
    );
  });

  it('[MTA-03.1][MTA-03.2][MTA-03.3][MTA-NF2] hora das 09:00 sem varredura: a das 14:00 enfileira, e o dia não se repete', async () => {
    await sweep(sp('2026-11-08', 8, 10));
    expect(await jobsFor([ids.locationA1])).toHaveLength(0);
    // Deploy ou troca de líder: nenhuma varredura das 09:00 às 13:59.
    await sweep(sp('2026-11-08', 14, 10));
    expect((await jobsFor([ids.locationA1])).map((j) => j.data.localDate)).toEqual(['2026-11-08']);
    await sweep(sp('2026-11-08', 15, 10));
    await sweep(sp('2026-11-08', 23, 50));
    expect(await jobsFor([ids.locationA1])).toHaveLength(1);
    // Dia seguinte: nada antes das 09:00; depois, o job do dia novo.
    await sweep(sp('2026-11-09', 0, 10));
    expect(await jobsFor([ids.locationA1])).toHaveLength(1);
    await sweep(sp('2026-11-09', 9, 10));
    expect((await jobsFor([ids.locationA1])).map((j) => j.data.localDate).sort()).toEqual([
      '2026-11-08',
      '2026-11-09',
    ]);
  });

  it('[MTA-NF2] duas varreduras na mesma hora: um job só e nenhuma notificação repetida', async () => {
    const now = sp('2026-11-10', 9, 5);
    await sweep(now);
    await alertsQueue.obliterate({ force: true });
    // Mesma hora: a marca no Redis segura a segunda varredura.
    await sweep(sp('2026-11-10', 9, 40));
    expect(await jobsFor([ids.locationA1])).toHaveLength(0);

    // Sem a marca (Redis perdeu a chave), o `jobId` por sub-conta e dia segura a fila.
    await redis.del(`scheduler:alerts-sweep:${Math.floor(now.getTime() / HOUR)}`);
    await sweep(now);
    await redis.del(`scheduler:alerts-sweep:${Math.floor(now.getTime() / HOUR)}`);
    await sweep(sp('2026-11-10', 9, 50));
    const jobs = await jobsFor([ids.locationA1]);
    expect(jobs).toHaveLength(1);

    // O mesmo job rodado duas vezes (dois workers): a `dedupe_key` segura o sino.
    const run = (job: Job<AlertsCheckJob>) => worker.get(AlertsProcessor).process(job);
    await Promise.all([run(jobs[0]!), run(jobs[0]!)]);
    const rows = await notificationsOf('NO_POSTS_SCHEDULED');
    expect(rows.map((r) => r.userId).sort()).toEqual([owner, manager].sort());
  });

  it('[MTA-03.1] sub-conta arquivada fica fora da varredura e o job dela não notifica', async () => {
    await db.location.update({ where: { id: ids.locationA1 }, data: { status: 'ARCHIVED' } });
    await sweep(sp('2026-11-10', 9));
    expect(await jobsFor([ids.locationA1])).toHaveLength(0);
    expect(await check('2026-11-10')).toEqual({ skipped: 'LOCATION_INACTIVE', notified: [] });
    expect(await notificationsOf('NO_POSTS_SCHEDULED')).toHaveLength(0);
  });

  it('[MTA-NF2] 1.000 sub-contas enfileiradas em até 5 s', async () => {
    const many = Array.from({ length: 1_000 }, (_, i) => ({
      id: randomUUID(),
      agencyId: ids.agencyA,
      name: `Volume ${i} ${randomUUID().slice(0, 6)}`,
    }));
    await db.location.createMany({ data: many });
    const now = sp('2026-11-10', 9, 1);
    const started = performance.now();
    await sweep(now);
    const elapsed = performance.now() - started;
    expect(await jobsFor(many.map((l) => l.id))).toHaveLength(1_000);
    expect(elapsed).toBeLessThan(5_000);
    await db.location.updateMany({
      where: { id: { in: many.map((l) => l.id) } },
      data: { status: 'ARCHIVED' },
    });
  });
});

describe('Sem posts agendados', () => {
  // Terça, 10/11/2026, 09:00 em São Paulo.
  const today = '2026-11-10';
  const now = sp(today, 9);

  it('[MTA-03.1][MTA-03.4] sem nada nos próximos 5 dias: notifica OWNER e MANAGER, não o EDITOR nem a outra agência', async () => {
    // Fora da janela: depois de 5 × 24 h, e já passado.
    await seedPending({ status: 'SCHEDULED', runAt: new Date(now.getTime() + 5 * DAY + 60_000) });
    await seedPending({ status: 'SCHEDULED', runAt: new Date(now.getTime() - HOUR) });
    expect(await check(today)).toEqual({ notified: ['NO_POSTS_SCHEDULED'] });
    const rows = await notificationsOf('NO_POSTS_SCHEDULED');
    expect(rows.map((r) => r.userId).sort()).toEqual([owner, manager].sort());
    expect(rows[0]!.data).toEqual({ days: 5 });
    expect(rows[0]!.dedupeKey).toMatch(new RegExp(`^no-posts:${ids.locationA1}:2026-W46:`));
    expect(await db.notification.count({ where: { agencyId: ids.agencyB } })).toBe(0);
  });

  it('[MTA-03.1] um destino pendente na janela basta (inclusive RETRYING pela nova tentativa)', async () => {
    await seedPending({ status: 'SCHEDULED', runAt: new Date(now.getTime() + 2 * DAY) });
    expect(await check(today)).toEqual({ notified: [] });

    await db.postTarget.deleteMany({ where: { locationId: ids.locationA1 } });
    await seedPending({
      status: 'RETRYING',
      runAt: new Date(now.getTime() - HOUR),
      nextAttemptAt: new Date(now.getTime() + 10 * 60_000),
    });
    expect(await check(today)).toEqual({ notified: [] });
    expect(await notificationsOf('NO_POSTS_SCHEDULED')).toHaveLength(0);
  });

  it('[MTA-03.1] post apagado e modelo oculto de série não contam', async () => {
    await seedPending(
      { status: 'SCHEDULED', runAt: new Date(now.getTime() + DAY) },
      { deletedAt: new Date() },
    );
    await seedPending(
      { status: 'SCHEDULED', runAt: new Date(now.getTime() + DAY) },
      { isSeriesTemplate: true },
    );
    expect(await check(today)).toEqual({ notified: ['NO_POSTS_SCHEDULED'] });
  });

  it('[MTA-03.5] N ajustado (7 dias) e alerta desligado', async () => {
    await seedPending({ status: 'SCHEDULED', runAt: new Date(now.getTime() + 6 * DAY) });
    await settings({ noPostsDays: 7 });
    expect(await check(today)).toEqual({ notified: [] });
    await db.locationAlertSettings.update({
      where: { locationId: ids.locationA1 },
      data: { noPostsDays: 5 },
    });
    expect(await check(today)).toEqual({ notified: ['NO_POSTS_SCHEDULED'] });
    expect((await notificationsOf('NO_POSTS_SCHEDULED'))[0]!.data).toEqual({ days: 5 });

    await db.notification.deleteMany({ where: { locationId: ids.locationA1 } });
    await db.locationAlertSettings.update({
      where: { locationId: ids.locationA1 },
      data: { noPostsEnabled: false },
    });
    expect(await check(today)).toEqual({ notified: [] });
    expect(await notificationsOf('NO_POSTS_SCHEDULED')).toHaveLength(0);
  });

  it('[MTA-03.1] no máximo uma vez por semana local (segunda a domingo)', async () => {
    await check('2026-11-10');
    await check('2026-11-12');
    // Domingo, 15/11: mesma semana ISO.
    await check('2026-11-15');
    expect(await notificationsOf('NO_POSTS_SCHEDULED')).toHaveLength(2);
    // Segunda, 16/11: semana nova.
    await check('2026-11-16');
    const rows = await notificationsOf('NO_POSTS_SCHEDULED');
    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((r) => r.dedupeKey.split(':')[2]))).toEqual(new Set(['2026-W46', '2026-W47']));
  });

  it('[MTA-03.4] e-mail respeita o grupo "Alertas" das preferências', async () => {
    await db.notificationPreference.create({
      data: { userId: manager, agencyId: ids.agencyA, emailDisabled: ['ALERTS'] },
    });
    await check(today);
    const rows = await notificationsOf('NO_POSTS_SCHEDULED');
    expect(rows).toHaveLength(2);
    const jobs = (await notificationsQueue.getJobs(['waiting', 'delayed', 'prioritized'])).filter(
      (j) => j.name === NOTIFICATION_EMAIL_JOB,
    );
    const emailed = jobs.map(
      (j) => rows.find((r) => r.id === (j.data as { notificationId: string }).notificationId)?.userId,
    );
    expect(emailed).toEqual([owner]);
  });
});

describe('Queda de engajamento', () => {
  // Dia 8 de novembro: compara outubro (mês que fechou, já em T+7d) com setembro.
  const day8 = '2026-11-08';

  beforeEach(async () => {
    // Algo agendado: o alerta de sem posts não entra nestes testes.
    await seedPending({ status: 'SCHEDULED', runAt: new Date(sp(day8, 9).getTime() + DAY) });
  });

  it('[MTA-03.2] queda de 40% (5% → 3%) com 5 posts em cada mês: notifica com as duas taxas', async () => {
    await month('2026-09', 5, 49);
    await month('2026-10', 5, 29);
    expect(await check(day8)).toEqual({ notified: ['ENGAGEMENT_DROP'] });
    const rows = await notificationsOf('ENGAGEMENT_DROP');
    expect(rows.map((r) => r.userId).sort()).toEqual([owner, manager].sort());
    expect(rows[0]!.data).toEqual({ month: '2026-10', previousRate: 5, rate: 3, dropPct: 40 });
    expect(rows[0]!.dedupeKey).toMatch(new RegExp(`^engagement-drop:${ids.locationA1}:2026-10:`));
    // Mesmo mês de novo (job repetido): nada novo.
    await check(day8);
    expect(await notificationsOf('ENGAGEMENT_DROP')).toHaveLength(2);
  });

  it('[MTA-03.2] queda menor que X e outro dia do mês: sem alerta; X ajustado', async () => {
    await month('2026-09', 5, 49);
    await month('2026-10', 5, 39);
    expect(await check(day8)).toEqual({ notified: [] });
    // X ajustado para 20: a queda de 20% passa a contar, só no dia 8 (o dia 1 não confere mais).
    // Sem o alerta de sem posts: o agendado do beforeEach fica fora da janela vista do dia 1.
    await settings({ engagementDropPct: 20, noPostsEnabled: false });
    expect(await check('2026-11-01')).toEqual({ notified: [] });
    expect(await check('2026-11-07')).toEqual({ notified: [] });
    expect(await check(day8)).toEqual({ notified: ['ENGAGEMENT_DROP'] });
  });

  it('[MTA-03.2] menos de 5 posts em um dos meses: sem alerta', async () => {
    await month('2026-09', 5, 49);
    await month('2026-10', 4, 9);
    expect(await check(day8)).toEqual({ notified: [] });
    expect(await notificationsOf('ENGAGEMENT_DROP')).toHaveLength(0);
  });

  it('[MTA-03.5] desligado: sem alerta', async () => {
    await month('2026-09', 5, 49);
    await month('2026-10', 5, 9);
    await settings({ engagementDropEnabled: false });
    expect(await check(day8)).toEqual({ notified: [] });
  });
});

describe('Metas abaixo do ritmo', () => {
  const day20 = '2026-11-20';

  beforeEach(async () => {
    await seedPending({ status: 'SCHEDULED', runAt: new Date(sp(day20, 9).getTime() + DAY) });
    // 5 posts em novembro, taxa de 3%.
    await month('2026-11', 5, 29);
  });

  const goals = (
    rows: { metric: 'POSTS' | 'REACH' | 'ENGAGEMENT_RATE' | 'FOLLOWER_GROWTH'; target: number }[],
  ) =>
    db.locationGoal.createMany({
      data: rows.map((r) => ({ locationId: ids.locationA1, updatedBy: owner, ...r })),
    });

  it('[MTA-03.3] no dia 20, só as metas abaixo do ritmo (sem dados fica de fora), uma vez por mês', async () => {
    await goals([
      // Esperado no dia 20: 30 × 20 ÷ 30 = 20; atual 5 → abaixo do ritmo.
      { metric: 'POSTS', target: 30 },
      // Taxa de 3% contra a meta de 4% (a taxa não acumula) → abaixo do ritmo.
      { metric: 'ENGAGEMENT_RATE', target: 4 },
      { metric: 'REACH', target: 1 },
      // Sem dados diários de seguidores → "Sem dados": não alerta.
      { metric: 'FOLLOWER_GROWTH', target: 100 },
    ]);
    expect(await check('2026-11-19')).toEqual({ notified: [] });
    expect(await check(day20)).toEqual({ notified: ['GOALS_BEHIND'] });
    const rows = await notificationsOf('GOALS_BEHIND');
    expect(rows.map((r) => r.userId).sort()).toEqual([owner, manager].sort());
    expect(rows[0]!.data).toEqual({
      month: '2026-11',
      goals: [
        { metric: 'POSTS', current: 5, target: 30 },
        { metric: 'ENGAGEMENT_RATE', current: 3, target: 4 },
      ],
    });
    expect(rows[0]!.dedupeKey).toMatch(new RegExp(`^goals-behind:${ids.locationA1}:2026-11:`));
    await check(day20);
    expect(await notificationsOf('GOALS_BEHIND')).toHaveLength(2);
  });

  it('[MTA-03.3] metas no ritmo ou atingidas e sub-conta sem metas: sem alerta', async () => {
    expect(await check(day20)).toEqual({ notified: [] });
    // Esperado 6 × 20 ÷ 30 = 4; atual 5 → no ritmo.
    await goals([
      { metric: 'POSTS', target: 6 },
      { metric: 'ENGAGEMENT_RATE', target: 3 },
    ]);
    expect(await check(day20)).toEqual({ notified: [] });
  });

  it('[MTA-03.3][MTA-03.4] falha passageira ao notificar: o job falha e a nova tentativa notifica uma vez só', async () => {
    await goals([{ metric: 'POSTS', target: 30 }]);
    // Sem nada agendado: o job do dia 20 notifica "Sem posts" e depois "Metas abaixo do ritmo".
    await db.postTarget.deleteMany({ where: { locationId: ids.locationA1, status: 'SCHEDULED' } });
    const notifications = (worker.get(AlertsService) as unknown as { notifications: NotificationsService })
      .notifications;
    const internal = notifications as unknown as { write: (e: NotifyEvent) => Promise<void> };
    const write = internal.write.bind(notifications);
    let calls = 0;
    const spy = vi.spyOn(internal, 'write').mockImplementation(async (e) => {
      calls += 1;
      if (calls === 2) throw new Error('banco fora');
      return write(e);
    });
    try {
      const job = await alertsQueue.add(
        ALERTS_CHECK_JOB,
        { agencyId: ids.agencyA, locationId: ids.locationA1, localDate: day20 },
        { jobId: `alerts-${ids.locationA1}-${day20}` },
      );
      const run = () => worker.get(AlertsProcessor).process(job);
      await expect(run()).rejects.toThrow('banco fora');
      expect(await notificationsOf('NO_POSTS_SCHEDULED')).toHaveLength(2);
      expect(await notificationsOf('GOALS_BEHIND')).toHaveLength(0);

      // Nova tentativa do mesmo job: a dedupe_key segura o "Sem posts"; as metas saem uma vez.
      await expect(run()).resolves.toEqual({ notified: ['NO_POSTS_SCHEDULED', 'GOALS_BEHIND'] });
      await run();
      expect(await notificationsOf('NO_POSTS_SCHEDULED')).toHaveLength(2);
      const rows = await notificationsOf('GOALS_BEHIND');
      expect(rows.map((r) => r.userId).sort()).toEqual([owner, manager].sort());
      // O relógio do job é o do dia 20 (fim do dia), não o de hoje: esperado 20 → 5 abaixo do ritmo.
      expect(rows[0]!.data).toEqual({
        month: '2026-11',
        goals: [{ metric: 'POSTS', current: 5, target: 30 }],
      });

      // Os outros chamadores seguem com o `notify` que nunca lança.
      calls = 1;
      await expect(
        notifications.notify({
          agencyId: ids.agencyA,
          locationId: ids.locationA1,
          recipients: [owner],
          kind: 'NO_POSTS_SCHEDULED',
          dedupeKey: 'outro',
          data: { days: 5 },
        }),
      ).resolves.toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it('[MTA-03.5] desligado: sem alerta', async () => {
    await goals([{ metric: 'POSTS', target: 30 }]);
    await settings({ goalsBehindEnabled: false });
    expect(await check(day20)).toEqual({ notified: [] });
  });
});
