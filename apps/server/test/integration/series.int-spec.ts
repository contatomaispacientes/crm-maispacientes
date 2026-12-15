/** Recorrência semanal (spec 06, tarefa 4): séries na api e no worker, com Postgres e RLS reais. */
import { randomUUID } from 'node:crypto';
import {
  addDays,
  fromZonedParts,
  isoWeekdayOf,
  localDate,
  occurrences,
  type PostDetail,
  SERIES_HORIZON_DAYS,
} from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Job } from 'bullmq';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { dateValue } from '../../src/modules/posts/series-store';
import { MATERIALIZE_SERIES_JOB, type MaterializeSeriesJob } from '../../src/modules/posts/series-queue';
import { SeriesProcessor } from '../../src/modules/posts/series.processor';
import { PostsService } from '../../src/modules/posts/posts.service';
import { SeriesService } from '../../src/modules/posts/series.service';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

const TZ = 'America/Sao_Paulo';

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let userId: string;
let accountId: string;

type Role = 'MANAGER' | 'EDITOR';

async function as(role: Role, locationId = ids.locationA1) {
  await db.locationUser.updateMany({ where: { userId, locationId: ids.locationA1 }, data: { role } });
  const token = new JwtService().sign(
    { sub: userId, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
  const call = (method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string) => {
    const agent = request(app.getHttpServer());
    return agent[method](`/api/v1/locations/${locationId}${path}`).set('Authorization', `Bearer ${token}`);
  };
  return {
    create: (body: object) => call('post', '/posts').send(body),
    schedule: (id: string, body: object) => call('post', `/posts/${id}/schedule`).send(body),
    update: (id: string, body: object) => call('patch', `/posts/${id}`).send(body),
    cancel: (id: string) => call('post', `/posts/${id}/cancel`),
    remove: (id: string) => call('delete', `/posts/${id}`),
    get: (id: string) => call('get', `/posts/${id}`),
    list: (query = '') => call('get', `/posts${query}`),
    ids: (query = '') => call('get', `/posts/ids${query}`),
    calendar: (from: string, to: string) => call('get', `/posts/calendar?from=${from}&to=${to}`),
    seriesUpdate: (seriesId: string, fromPostId: string) =>
      call('put', `/series/${seriesId}`).send({ fromPostId }),
    seriesEnd: (seriesId: string, fromPostId: string) =>
      call('post', `/series/${seriesId}/end`).send({ fromPostId }),
  };
}

async function newAccount(locationId = ids.locationA1) {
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
  return account.id;
}

async function seedDraft(caption = 'Legenda da série', locationId = ids.locationA1, account = accountId) {
  const post = await db.post.create({ data: { locationId, caption, createdBy: userId } });
  await db.postTarget.create({
    data: { postId: post.id, locationId, accountId: account, platform: 'FACEBOOK', format: 'TEXT' },
  });
  return post.id;
}

/** 09:00 local de daqui a `days` dias. */
function localNine(days: number): Date {
  const [year, month, day] = addDays(localDate(new Date(), TZ), days).split('-').map(Number) as [
    number,
    number,
    number,
  ];
  return fromZonedParts({ year, month, day, hour: 9, minute: 0 }, TZ);
}

/** Ocorrências vivas (não apagadas, sem o modelo) em ordem. */
const occurrencesOf = (seriesId: string) =>
  db.post.findMany({
    where: { seriesId, deletedAt: null, isSeriesTemplate: false },
    orderBy: { seriesOccurrence: 'asc' },
    include: { targets: true },
  });

const seriesOf = (postId: string) =>
  db.post.findUniqueOrThrow({ where: { id: postId } }).then((p) => p.seriesId!);

/** Instantes esperados depois do primeiro, até hoje + 56 dias no fuso. */
function expectedAfter(at: Date, weekdays: number[], until: string | null = null): number[] {
  const startsOn = localDate(at, TZ);
  return occurrences(
    { weekdays, until },
    startsOn,
    9 * 60,
    addDays(startsOn, 1),
    addDays(localDate(new Date(), TZ), SERIES_HORIZON_DAYS),
    TZ,
  ).map((d) => d.getTime());
}

const materialize = (seriesId: string, locationId = ids.locationA1) =>
  runInTenant({ agencyId: ids.agencyA, locationId }, () =>
    app.get(SeriesService).materialize(locationId, seriesId),
  );

/** Série criada pela api: agenda `at` com repetição nos dias dados. */
async function newSeries(weekdays?: number[], at = localNine(1)) {
  const postId = await seedDraft();
  const days = weekdays ?? [isoWeekdayOf(at, TZ)];
  const res = await (
    await as('MANAGER')
  ).schedule(postId, {
    at: at.toISOString(),
    repeat: { weekdays: days, until: null },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { postId, at, weekdays: days, seriesId: await seriesOf(postId) };
}

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  await redis.flushdb();
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
});

beforeEach(async () => {
  await redis.flushdb();
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  accountId = await newAccount();
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[LOP-02] criar a série', () => {
  it('[LOP-02.1][LOP-02.2] agendar com repetição cria a série e 8 semanas de ocorrências agendadas', async () => {
    const at = localNine(1);
    const day = isoWeekdayOf(at, TZ);
    const weekdays = [day, (day % 7) + 1];
    const { postId, seriesId } = await newSeries(weekdays, at);

    const series = await db.postSeries.findUniqueOrThrow({ where: { id: seriesId } });
    expect(series).toMatchObject({
      locationId: ids.locationA1,
      minuteOfDay: 9 * 60,
      startsOn: dateValue(localDate(at, TZ)),
      untilOn: null,
      materializedUntil: dateValue(addDays(localDate(new Date(), TZ), SERIES_HORIZON_DAYS)),
      endedAt: null,
      createdBy: userId,
    });
    expect(series.weekdays).toEqual([...weekdays].sort((a, b) => a - b));

    const posts = await occurrencesOf(seriesId);
    expect(posts[0]!.id).toBe(postId);
    expect(posts.map((p) => p.seriesOccurrence!.getTime())).toEqual([
      at.getTime(),
      ...expectedAfter(at, weekdays),
    ]);
    expect(posts.length).toBeGreaterThanOrEqual(16);
    for (const post of posts) {
      expect(post).toMatchObject({ status: 'SCHEDULED', caption: 'Legenda da série', createdBy: userId });
      expect(post.scheduledAt).toEqual(post.seriesOccurrence);
      expect(post.targets.map((t) => [t.status, t.accountId, t.runAt])).toEqual([
        ['SCHEDULED', accountId, post.seriesOccurrence],
      ]);
    }

    // O modelo oculto: cópia do conteúdo, destinos sempre DRAFT.
    const template = await db.post.findUniqueOrThrow({
      where: { id: series.templatePostId },
      include: { targets: true },
    });
    expect(template).toMatchObject({ isSeriesTemplate: true, status: 'DRAFT', caption: 'Legenda da série' });
    expect(template.targets.map((t) => [t.status, t.runAt])).toEqual([['DRAFT', null]]);

    const detail = (await (await as('MANAGER')).get(postId)).body as PostDetail;
    expect(detail).toMatchObject({
      seriesId,
      series: { weekdays: series.weekdays, until: null, endedAt: null },
    });
  });

  it('[LOP-02.1] criar já agendado com repetição (POST /posts com schedule.repeat)', async () => {
    const at = localNine(2);
    const until = addDays(localDate(at, TZ), 21);
    const res = await (
      await as('MANAGER')
    ).create({
      caption: 'Criado com repetição',
      targets: [{ accountId, format: 'TEXT' }],
      schedule: { at: at.toISOString(), repeat: { weekdays: [isoWeekdayOf(at, TZ)], until } },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const post = res.body as PostDetail;
    expect(post.seriesId).not.toBeNull();
    expect(post.series).toMatchObject({ until });
    const posts = await occurrencesOf(post.seriesId!);
    // Toda semana até a data final: o primeiro e mais 3.
    expect(posts.map((p) => p.seriesOccurrence!.getTime())).toEqual(
      [0, 7, 14, 21].map((d) => localNine(2 + d).getTime()),
    );
    const series = await db.postSeries.findUniqueOrThrow({ where: { id: post.seriesId! } });
    expect(series.materializedUntil).toEqual(dateValue(until));
  });

  it('[LOP-02.5] regras do repeat → VALIDATION_ERROR; nada é agendado nem criado', async () => {
    const at = localNine(1);
    const day = isoWeekdayOf(at, TZ);
    const otherDay = (day % 7) + 1;
    const start = localDate(at, TZ);
    const cases = [
      {
        body: { at: at.toISOString(), repeat: { weekdays: [otherDay], until: null } },
        path: 'repeat.weekdays',
      },
      {
        body: { at: at.toISOString(), repeat: { weekdays: [day], until: addDays(start, -1) } },
        path: 'repeat.until',
      },
      {
        body: { at: at.toISOString(), repeat: { weekdays: [day], until: addDays(start, 366) } },
        path: 'repeat.until',
      },
      { body: { now: true, repeat: { weekdays: [day], until: null } }, path: 'repeat' },
      { body: { at: at.toISOString(), repeat: { weekdays: [day, day], until: null } }, path: undefined },
      { body: { at: at.toISOString(), repeat: { weekdays: [day], until: '31/12/2027' } }, path: undefined },
    ];
    const manager = await as('MANAGER');
    for (const { body, path } of cases) {
      const postId = await seedDraft();
      const res = await manager.schedule(postId, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      if (path) expect(JSON.stringify(res.body.error)).toContain(path);
      const post = await db.post.findUniqueOrThrow({ where: { id: postId }, include: { targets: true } });
      expect(post.seriesId).toBeNull();
      expect(post.targets.map((t) => t.status)).toEqual(['DRAFT']);
    }
    expect(await db.postSeries.count({ where: { locationId: ids.locationA1 } })).toBe(0);
    expect(await db.post.count({ where: { locationId: ids.locationA1, isSeriesTemplate: true } })).toBe(0);
  });

  it('[LOP-02.5] post que já é de uma série → 409 POST_ALREADY_IN_SERIES', async () => {
    const { postId, at, weekdays } = await newSeries();
    const res = await (
      await as('MANAGER')
    ).schedule(postId, {
      at: at.toISOString(),
      repeat: { weekdays, until: null },
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('POST_ALREADY_IN_SERIES');
    expect(await db.postSeries.count({ where: { locationId: ids.locationA1 } })).toBe(1);
    // Sem repetição, reagendar uma ocorrência sozinha continua valendo.
    const moved = await (await as('MANAGER')).schedule(postId, { at: localNine(3).toISOString() });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
  });

  it('[LOP-NF2] 7 dias por semana (56 ocorrências) termina em até 10 s', async () => {
    const started = Date.now();
    const { seriesId } = await newSeries([1, 2, 3, 4, 5, 6, 7]);
    const elapsed = Date.now() - started;
    expect((await occurrencesOf(seriesId)).length).toBeGreaterThanOrEqual(56);
    expect(elapsed).toBeLessThanOrEqual(10_000);
  });
});

describe('[LOP-02.2][LOP-02.4][LOP-NF3] materializar', () => {
  /** Série criada direto no banco, ainda sem nenhuma ocorrência além da primeira. */
  async function rawSeries(weekdays: number[], at = localNine(1)) {
    const postId = await seedDraft();
    const templateId = await seedDraft();
    await db.post.update({ where: { id: templateId }, data: { isSeriesTemplate: true } });
    const startsOn = dateValue(localDate(at, TZ));
    const series = await db.postSeries.create({
      data: {
        locationId: ids.locationA1,
        templatePostId: templateId,
        weekdays,
        minuteOfDay: 9 * 60,
        startsOn,
        materializedUntil: startsOn,
        createdBy: userId,
      },
    });
    await db.post.update({ where: { id: postId }, data: { seriesId: series.id, seriesOccurrence: at } });
    return { seriesId: series.id, at };
  }

  it('[LOP-NF3] dois materialize em paralelo não duplicam ocorrência', async () => {
    const { seriesId, at } = await rawSeries([1, 3, 5, 7]);
    const results = await Promise.all([materialize(seriesId), materialize(seriesId), materialize(seriesId)]);
    const expected = expectedAfter(at, [1, 3, 5, 7]);
    expect(results.reduce((sum, r) => sum + r.scheduled + r.drafts, 0)).toBe(expected.length);
    const posts = await db.post.findMany({ where: { seriesId, isSeriesTemplate: false, deletedAt: null } });
    expect(posts.length).toBe(expected.length + 1);
    expect(new Set(posts.map((p) => p.seriesOccurrence!.getTime())).size).toBe(posts.length);
    // A unicidade no banco é a última barreira, e chega como P2002 (o que a materialização trata).
    await expect(
      db.post.create({
        data: {
          locationId: ids.locationA1,
          caption: 'Duplicada',
          createdBy: userId,
          seriesId,
          seriesOccurrence: new Date(expected[0]!),
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it.each([
    ['NONE', 'NONE', null],
    ['INTERNAL', 'PENDING_INTERNAL', 'SUBMIT'],
    ['INTERNAL_AND_CLIENT', 'PENDING_INTERNAL', 'SUBMIT'],
    ['CLIENT', 'PENDING_CLIENT', 'SEND_TO_CLIENT'],
  ] as const)(
    '[APR-05.1][APR-06.4] modo %s: a ocorrência materializada nasce em %s, com evento do sistema',
    async (mode, status, action) => {
      await db.location.update({ where: { id: ids.locationA1 }, data: { approvalMode: mode } });
      const { seriesId } = await rawSeries([isoWeekdayOf(localNine(1), TZ)]);
      // Como no worker: contexto do tenant sem usuário.
      const result = await materialize(seriesId);
      expect(result.scheduled).toBeGreaterThan(0);

      const created = (await occurrencesOf(seriesId)).slice(1);
      expect(created.length).toBe(result.scheduled + result.drafts);
      const createdIds = created.map((p) => p.id);
      for (const post of created) expect(post.approvalStatus).toBe(status);
      const events = await db.postApprovalEvent.findMany({ where: { postId: { in: createdIds } } });
      const audits = await db.auditLog.findMany({
        where: { entity: 'post', entityId: { in: createdIds }, action: { startsWith: 'post.approval_' } },
      });
      if (!action) {
        expect(events).toEqual([]);
        expect(audits).toEqual([]);
        return;
      }
      expect(events).toHaveLength(created.length);
      for (const event of events) {
        expect(event).toMatchObject({
          action,
          fromStatus: 'NONE',
          toStatus: status,
          postVersion: 1,
          userId: null,
          linkId: null,
          comment: null,
        });
      }
      expect(audits).toHaveLength(created.length);
      for (const audit of audits) expect(audit.userId).toBeNull();
    },
  );

  it('[APR-05.1] materializada pela api (com usuário no contexto), a auditoria fica sem usuário', async () => {
    await db.location.update({ where: { id: ids.locationA1 }, data: { approvalMode: 'INTERNAL' } });
    const { postId, seriesId } = await newSeries();
    const [first, ...rest] = await occurrencesOf(seriesId);
    expect(first!.id).toBe(postId);
    // O primeiro foi agendado por quem publica: aprovado por ele (APR-02.3).
    expect(first!.approvalStatus).toBe('APPROVED');
    expect(rest.length).toBeGreaterThan(0);
    for (const post of rest) expect(post.approvalStatus).toBe('PENDING_INTERNAL');
    const audits = await db.auditLog.findMany({
      where: { action: 'post.approval_submitted', entityId: { in: rest.map((p) => p.id) } },
    });
    expect(audits).toHaveLength(rest.length);
    for (const audit of audits) expect(audit.userId).toBeNull();
  });

  it('[LOP-02.2] o worker (fila series) materializa no contexto do tenant do job', async () => {
    const { seriesId, at } = await rawSeries([isoWeekdayOf(localNine(1), TZ)]);
    const processor = new SeriesProcessor(app.get(SeriesService));
    const job = {
      name: MATERIALIZE_SERIES_JOB,
      data: { agencyId: ids.agencyA, locationId: ids.locationA1, seriesId },
    } as Job<MaterializeSeriesJob>;
    const result = await processor.process(job);
    expect(result.scheduled).toBe(expectedAfter(at, [isoWeekdayOf(at, TZ)]).length);
    // Job de outra sub-conta não enxerga a série (RLS): nada é criado.
    const other = await new SeriesProcessor(app.get(SeriesService)).process({
      ...job,
      data: { agencyId: ids.agencyA, locationId: ids.locationA2, seriesId },
    } as Job<MaterializeSeriesJob>);
    expect(other).toEqual({ scheduled: 0, drafts: 0 });
  });

  it('[LOP-02.4] conta precisando reconectar: as ocorrências viram rascunhos com dia e hora planejados', async () => {
    const { seriesId, at } = await rawSeries([isoWeekdayOf(localNine(1), TZ)]);
    await db.socialAccount.update({
      where: { id: accountId },
      data: { status: 'NEEDS_REAUTH', statusReason: 'TOKEN_EXPIRED' },
    });
    const result = await materialize(seriesId);
    const expected = expectedAfter(at, [isoWeekdayOf(at, TZ)]);
    expect(result).toEqual({ scheduled: 0, drafts: expected.length });
    const posts = (await occurrencesOf(seriesId)).slice(1);
    expect(posts.map((p) => [p.status, p.plannedAt!.getTime(), p.scheduledAt])).toEqual(
      expected.map((t) => ['DRAFT', t, null]),
    );
    expect(posts.flatMap((p) => p.targets.map((t) => t.status))).toEqual(expected.map(() => 'DRAFT'));
  });

  it('[LOP-02.2] série encerrada ou já no horizonte não materializa', async () => {
    const { seriesId } = await rawSeries([1, 2, 3, 4, 5, 6, 7]);
    await db.postSeries.update({ where: { id: seriesId }, data: { endedAt: new Date() } });
    expect(await materialize(seriesId)).toEqual({ scheduled: 0, drafts: 0 });
    await db.postSeries.update({ where: { id: seriesId }, data: { endedAt: null } });
    await materialize(seriesId);
    expect(await materialize(seriesId)).toEqual({ scheduled: 0, drafts: 0 });
  });

  it('[LOP-02.4] erro inesperado no agendamento não deixa rascunho órfão; a próxima rodada cria', async () => {
    const day = isoWeekdayOf(localNine(1), TZ);
    const { seriesId, at } = await rawSeries([day]);
    const spy = vi
      .spyOn(app.get(PostsService), 'scheduleWithin')
      .mockRejectedValueOnce(new Error('falha inesperada'));
    await expect(materialize(seriesId)).rejects.toThrow('falha inesperada');
    spy.mockRestore();
    // Nada além da primeira ocorrência, e o horizonte não andou.
    expect((await occurrencesOf(seriesId)).length).toBe(1);
    expect(await db.post.count({ where: { seriesId, isSeriesTemplate: false } })).toBe(1);
    const series = await db.postSeries.findUniqueOrThrow({ where: { id: seriesId } });
    expect(series.materializedUntil).toEqual(series.startsOn);

    const expected = expectedAfter(at, [day]);
    expect(await materialize(seriesId)).toEqual({ scheduled: expected.length, drafts: 0 });
    const posts = (await occurrencesOf(seriesId)).slice(1);
    expect(posts.map((p) => [p.status, p.seriesOccurrence!.getTime()])).toEqual(
      expected.map((t) => ['SCHEDULED', t]),
    );
  });
});

describe('[LOP-03] editar e encerrar', () => {
  /** Série semanal; a terceira ocorrência já publicada. */
  async function seriesWithPublished() {
    const { seriesId, postId } = await newSeries();
    const posts = await occurrencesOf(seriesId);
    const published = posts[2]!;
    await db.postTarget.updateMany({
      where: { postId: published.id },
      data: { status: 'PUBLISHED', publishedAt: new Date(), externalId: 'na-rede' },
    });
    return { seriesId, firstId: postId, posts, published };
  }

  it('[LOP-03.2][LOP-03.4] esta e as próximas: seguintes recebem o conteúdo; a publicada e as anteriores ficam', async () => {
    const { seriesId, posts, published } = await seriesWithPublished();
    const from = posts[1]!;
    const manager = await as('MANAGER');
    // Uma seguinte editada sozinha antes também recebe o conteúdo novo.
    const later = posts[4]!;
    expect(
      (await manager.update(later.id, { version: later.version, caption: 'Editada sozinha' })).status,
    ).toBe(200);
    const patched = await manager.update(from.id, { version: from.version, caption: 'Conteúdo novo' });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);

    const res = await manager.seriesUpdate(seriesId, from.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((res.body as PostDetail).id).toBe(from.id);

    const after = await occurrencesOf(seriesId);
    expect(after.map((p) => p.seriesOccurrence!.getTime())).toEqual(
      posts.map((p) => p.seriesOccurrence!.getTime()),
    );
    const byOccurrence = new Map(after.map((p) => [p.seriesOccurrence!.getTime(), p]));
    expect(byOccurrence.get(posts[0]!.seriesOccurrence!.getTime())).toMatchObject({
      id: posts[0]!.id,
      caption: 'Legenda da série',
    });
    expect(byOccurrence.get(from.seriesOccurrence!.getTime())).toMatchObject({
      id: from.id,
      caption: 'Conteúdo novo',
    });
    // LOP-03.4: a publicada não muda nem some.
    expect(byOccurrence.get(published.seriesOccurrence!.getTime())).toMatchObject({
      id: published.id,
      caption: 'Legenda da série',
    });
    for (const post of after.slice(3)) {
      expect(post.id).not.toBe(
        posts.find((p) => p.seriesOccurrence!.getTime() === post.seriesOccurrence!.getTime())!.id,
      );
      expect(post).toMatchObject({ caption: 'Conteúdo novo', status: 'SCHEDULED' });
    }
    // As antigas foram apagadas (lógico) e canceladas.
    const dropped = await db.post.findMany({
      where: { id: { in: posts.slice(3).map((p) => p.id) } },
      include: { targets: true },
    });
    for (const post of dropped) {
      expect(post.deletedAt).not.toBeNull();
      expect(post.targets.map((t) => t.status)).toEqual(['CANCELED']);
    }
    const { templatePostId } = await db.postSeries.findUniqueOrThrow({ where: { id: seriesId } });
    expect((await db.post.findUniqueOrThrow({ where: { id: templatePostId } })).caption).toBe(
      'Conteúdo novo',
    );
  });

  it('[LOP-03.3][LOP-03.4] encerrar: as seguintes não enviadas somem; a escolhida, as anteriores e a publicada ficam', async () => {
    const { seriesId, posts, published } = await seriesWithPublished();
    const from = posts[1]!;
    const res = await (await as('MANAGER')).seriesEnd(seriesId, from.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((res.body as PostDetail).series).toMatchObject({
      until: localDate(from.seriesOccurrence!, TZ),
      endedAt: expect.any(String),
    });
    const after = await occurrencesOf(seriesId);
    expect(after.map((p) => p.id)).toEqual([posts[0]!.id, from.id, published.id]);
    expect(await materialize(seriesId)).toEqual({ scheduled: 0, drafts: 0 });
    expect((await occurrencesOf(seriesId)).length).toBe(3);
  });

  it('[LOP-03.5] apagar uma ocorrência sozinha não afeta as outras e ela não volta', async () => {
    const { seriesId } = await newSeries();
    const manager = await as('MANAGER');
    const gone = (await occurrencesOf(seriesId))[3];
    expect((await manager.cancel(gone!.id)).status).toBe(200);
    expect((await manager.remove(gone!.id)).status).toBe(204);
    const remaining = await occurrencesOf(seriesId);
    expect(remaining.map((p) => p.id)).not.toContain(gone!.id);
    expect(remaining.every((p) => p.status === 'SCHEDULED')).toBe(true);

    // Nem a extensão (com o horizonte de volta) nem "esta e as próximas" a recriam.
    const series = await db.postSeries.findUniqueOrThrow({ where: { id: seriesId } });
    await db.postSeries.update({ where: { id: seriesId }, data: { materializedUntil: series.startsOn } });
    await materialize(seriesId);
    const res = await manager.seriesUpdate(seriesId, remaining[0]!.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const occurrencesNow = (await occurrencesOf(seriesId)).map((p) => p.seriesOccurrence!.getTime());
    expect(occurrencesNow).not.toContain(gone!.seriesOccurrence!.getTime());
    expect(occurrencesNow.length).toBe(remaining.length);
  });

  it('[LOP-03.5][LOP-03.2][LOP-03.3] cancelada sozinha sobrevive a "esta e as próximas" e a encerrar, sem voltar a SCHEDULED', async () => {
    const { seriesId } = await newSeries();
    const manager = await as('MANAGER');
    const posts = await occurrencesOf(seriesId);
    const canceled = posts[3]!;
    expect((await manager.cancel(canceled.id)).status).toBe(200);

    const res = await manager.seriesUpdate(seriesId, posts[0]!.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const kept = await db.post.findUniqueOrThrow({ where: { id: canceled.id }, include: { targets: true } });
    expect(kept).toMatchObject({
      deletedAt: null,
      seriesOccurrence: canceled.seriesOccurrence,
      status: 'CANCELED',
    });
    expect(kept.targets.map((t) => t.status)).toEqual(['CANCELED']);
    // Nenhuma outra ocorrência nasceu no mesmo instante.
    const instants = (await occurrencesOf(seriesId)).map((p) => p.seriesOccurrence!.getTime());
    expect(instants.filter((t) => t === canceled.seriesOccurrence!.getTime())).toHaveLength(1);
    expect(instants.length).toBe(posts.length);

    expect((await manager.seriesEnd(seriesId, posts[0]!.id)).status).toBe(200);
    expect(await db.post.findUniqueOrThrow({ where: { id: canceled.id } })).toMatchObject({
      deletedAt: null,
      status: 'CANCELED',
      seriesOccurrence: canceled.seriesOccurrence,
    });
    expect((await occurrencesOf(seriesId)).map((p) => p.id)).toEqual([posts[0]!.id, canceled.id]);
  });

  it('[LOP-03.2][LOP-03.3] ocorrência seguinte já vencida não some em "esta e as próximas" nem em encerrar', async () => {
    const { seriesId, postId } = await newSeries();
    // A ocorrência de partida e uma seguinte já vencida (retida por atraso).
    await db.post.update({
      where: { id: postId },
      data: { seriesOccurrence: new Date(Date.now() - 2 * 3_600_000) },
    });
    const overdue = await seedDraft('Vencida');
    await db.post.update({
      where: { id: overdue },
      data: { seriesId, seriesOccurrence: new Date(Date.now() - 3_600_000) },
    });
    await db.postTarget.updateMany({
      where: { postId: overdue },
      data: { status: 'ON_HOLD', holdReason: 'OVERDUE', runAt: new Date(Date.now() - 3_600_000) },
    });
    const manager = await as('MANAGER');
    const res = await manager.seriesUpdate(seriesId, postId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await db.post.findUniqueOrThrow({ where: { id: overdue } })).toMatchObject({ deletedAt: null });
    // As seguintes no futuro foram recriadas.
    const future = (await occurrencesOf(seriesId)).filter((p) => p.seriesOccurrence! > new Date());
    expect(future.length).toBeGreaterThan(0);
    expect(future.every((p) => p.status === 'SCHEDULED')).toBe(true);

    expect((await manager.seriesEnd(seriesId, postId)).status).toBe(200);
    expect(
      await db.post.findUniqueOrThrow({ where: { id: overdue }, include: { targets: true } }),
    ).toMatchObject({
      deletedAt: null,
      targets: [expect.objectContaining({ status: 'ON_HOLD' })],
    });
    expect((await occurrencesOf(seriesId)).map((p) => p.id).sort()).toEqual([postId, overdue].sort());
  });

  it('[LOP-03.3] encerrar com o fuso da sub-conta mudado não fica antes do primeiro dia (sem 500)', async () => {
    const [year, month, day] = addDays(localDate(new Date(), TZ), 1).split('-').map(Number) as [
      number,
      number,
      number,
    ];
    // 00:30 em São Paulo é a véspera em Pago Pago (UTC−11).
    const at = fromZonedParts({ year, month, day, hour: 0, minute: 30 }, TZ);
    const { seriesId, postId } = await newSeries(undefined, at);
    await db.location.update({ where: { id: ids.locationA1 }, data: { timezone: 'Pacific/Pago_Pago' } });
    const res = await (await as('MANAGER')).seriesEnd(seriesId, postId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const series = await db.postSeries.findUniqueOrThrow({ where: { id: seriesId } });
    expect(series.untilOn).toEqual(series.startsOn);
    expect(series.endedAt).not.toBeNull();
  });
});

describe('[LOP-02] o post-modelo fica oculto', () => {
  it('[LOP-02.1] fora da lista, dos ids, do calendário e do GET (404)', async () => {
    const { seriesId, at } = await newSeries();
    const { templatePostId } = await db.postSeries.findUniqueOrThrow({ where: { id: seriesId } });
    // O modelo com dia pretendido: mesmo assim não aparece.
    await db.post.update({ where: { id: templatePostId }, data: { plannedAt: at } });
    const manager = await as('MANAGER');

    const get = await manager.get(templatePostId);
    expect(get.status).toBe(404);
    expect(get.body.error.code).toBe('POST_NOT_FOUND');
    expect((await manager.update(templatePostId, { version: 1, caption: 'x' })).status).toBe(404);
    expect((await manager.remove(templatePostId)).status).toBe(404);

    const list = await manager.list('?pageSize=100');
    const listed = (list.body.items as { id: string }[]).map((p) => p.id);
    expect(listed).not.toContain(templatePostId);
    expect(listed.length).toBe((await occurrencesOf(seriesId)).length);
    expect((await manager.ids()).body.ids as string[]).not.toContain(templatePostId);

    const day = localDate(at, TZ);
    const calendar = await manager.calendar(day, day);
    expect(calendar.status, JSON.stringify(calendar.body)).toBe(200);
    expect((calendar.body.items as { id: string }[]).map((i) => i.id)).not.toContain(templatePostId);
    expect(calendar.body.days).toEqual([{ date: day, count: 1 }]);
  });
});

describe('[LOP-05] acesso e isolamento', () => {
  it('[LOP-05.1] EDITOR recebe 403 FORBIDDEN em editar, encerrar e agendar com repetição', async () => {
    const { seriesId, postId, at, weekdays } = await newSeries();
    const editor = await as('EDITOR');
    for (const res of [
      await editor.seriesUpdate(seriesId, postId),
      await editor.seriesEnd(seriesId, postId),
      await editor.schedule(await seedDraft(), { at: at.toISOString(), repeat: { weekdays, until: null } }),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
    expect((await db.postSeries.findUniqueOrThrow({ where: { id: seriesId } })).endedAt).toBeNull();
  });

  it('[LOP-05.2] série de outra sub-conta pela URL da A1 → 404 SERIES_NOT_FOUND, sem tocar nela', async () => {
    // Série da A2 (mesma agência), criada pelo OWNER.
    const accountA2 = await newAccount(ids.locationA2);
    const postA2 = await seedDraft('Da A2', ids.locationA2, accountA2);
    const owner = await db.user.create({
      data: {
        agencyId: ids.agencyA,
        agencyRole: 'OWNER',
        name: 'Dono',
        email: `${randomUUID()}@teste.local`,
      },
    });
    const token = new JwtService().sign(
      { sub: owner.id, agencyId: ids.agencyA, agencyRole: 'OWNER', scope: 'full' },
      { secret: TEST_JWT_SECRET, expiresIn: 900 },
    );
    const at = localNine(1);
    const created = await request(app.getHttpServer())
      .post(`/api/v1/locations/${ids.locationA2}/posts/${postA2}/schedule`)
      .set('Authorization', `Bearer ${token}`)
      .send({ at: at.toISOString(), repeat: { weekdays: [isoWeekdayOf(at, TZ)], until: null } });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const seriesA2 = await seriesOf(postA2);
    const before = await db.post.findMany({ where: { seriesId: seriesA2 }, orderBy: { id: 'asc' } });

    for (const path of [`/series/${seriesA2}`, `/series/${seriesA2}/end`]) {
      const req = request(app.getHttpServer());
      const call = path.endsWith('/end')
        ? req.post(`/api/v1/locations/${ids.locationA1}${path}`)
        : req.put(`/api/v1/locations/${ids.locationA1}${path}`);
      const res = await call.set('Authorization', `Bearer ${token}`).send({ fromPostId: postA2 });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('SERIES_NOT_FOUND');
    }
    // Série da A1 com ocorrência da A2 (ou de outra série) → POST_NOT_FOUND.
    const { seriesId } = await newSeries();
    const res = await (await as('MANAGER')).seriesEnd(seriesId, postA2);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('POST_NOT_FOUND');

    expect(await db.post.findMany({ where: { seriesId: seriesA2 }, orderBy: { id: 'asc' } })).toEqual(before);
    expect((await db.postSeries.findUniqueOrThrow({ where: { id: seriesA2 } })).endedAt).toBeNull();
  });
});
