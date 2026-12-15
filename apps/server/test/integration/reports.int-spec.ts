/**
 * Relatório mensal em PDF e envio por e-mail (spec 07, tarefa 5), com Postgres, RLS e Redis reais:
 * PDF com os números das Estatísticas, mês vazio, tempo com 300 destinos, configurações, "Enviar
 * agora", varredura do scheduler (antes e depois das 08:00 locais, sem duplicar), falhas e isolamento.
 */
import { randomUUID } from 'node:crypto';
import type { MetricsOverviewResponse, ReportSettingsResponse } from '@crmsociais/shared';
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
  formatCount,
  formatKpi,
  NO_DAILY_TEXT,
  NO_POSTS_TEXT,
  SOURCES_TEXT,
} from '../../src/modules/reports/monthly-report.pdf';
import { addMonths, currentMonth, lastDayOf } from '../../src/modules/reports/report-month';
import {
  MONTHLY_REPORT_JOB,
  type MonthlyReportJob,
  REPORT_JOB_OPTIONS,
  reportBackoff,
  REPORTS_QUEUE,
} from '../../src/modules/reports/reports-queue';
import { ReportsProcessor } from '../../src/modules/reports/reports.processor';
import { ReportsSweepService } from '../../src/modules/scheduling/reports-sweep';
import { LOCK_KEY } from '../../src/modules/scheduling/scheduler-keys';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { pdfText } from '../pdf-text';
import { createTestApi, TEST_JWT_SECRET, testEnv } from '../test-api';

const SP = 'America/Sao_Paulo';
const HOUR = 3_600_000;

let app: INestApplication;
let worker: INestApplicationContext;
let scheduler: INestApplicationContext;
let redis: Redis;
let db: PrismaClient;
let queue: Queue<MonthlyReportJob>;
let ids: TenantFixture;
let userId: string;
let userB: string;
let ig: string;
let fb: string;

/** Mês passado e o retrasado no fuso da sub-conta (o relatório só aceita os 12 últimos). */
const thisMonth = () => currentMonth(new Date(), SP);
const lastMonth = () => addMonths(thisMonth(), -1);

function tokenOf(sub: string, agencyId: string) {
  return new JwtService().sign(
    { sub, agencyId, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
}

async function as(role: 'MANAGER' | 'EDITOR' | 'VIEWER' = 'MANAGER', locationId = ids.locationA1) {
  await db.locationUser.updateMany({ where: { userId, locationId: ids.locationA1 }, data: { role } });
  const token = tokenOf(userId, ids.agencyA);
  const http = () => request(app.getHttpServer());
  const base = `/api/v1/locations/${locationId}`;
  const auth = (req: request.Test) => req.set('Authorization', `Bearer ${token}`);
  return {
    pdf: (month: string) =>
      auth(http().get(`${base}/reports/monthly`).query({ month }))
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        }),
    overview: (from: string, to: string) => auth(http().get(`${base}/metrics/overview`).query({ from, to })),
    settings: () => auth(http().get(`${base}/report-settings`)),
    put: (body: object) => auth(http().put(`${base}/report-settings`).send(body)),
    send: (body: object) => auth(http().post(`${base}/reports/monthly/send`).send(body)),
  };
}

const PLATFORM_OF = new Map<string, 'INSTAGRAM' | 'FACEBOOK' | 'TIKTOK' | 'YOUTUBE'>();

async function newAccount(locationId: string, platform: 'INSTAGRAM' | 'FACEBOOK' | 'TIKTOK' | 'YOUTUBE') {
  const account = await db.socialAccount.create({
    data: {
      locationId,
      platform,
      authProvider: platform === 'TIKTOK' ? 'TIKTOK' : platform === 'YOUTUBE' ? 'GOOGLE' : 'META_FACEBOOK',
      type:
        platform === 'FACEBOOK'
          ? 'FACEBOOK_PAGE'
          : platform === 'TIKTOK'
            ? 'TIKTOK_PROFILE'
            : platform === 'YOUTUBE'
              ? 'YOUTUBE_CHANNEL'
              : 'INSTAGRAM_BUSINESS',
      externalId: randomUUID(),
      name: `Conta ${platform}`,
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  PLATFORM_OF.set(account.id, platform);
  return account.id;
}

interface Seed {
  accountId: string;
  publishedAt: Date;
  reach: number | null;
  likes: number | null;
  /** Sem `views`, o dobro do alcance (TikTok e YouTube não têm alcance: passe as visualizações). */
  views?: number | null;
  caption?: string;
}

/** Destinos publicados direto no banco, com o último valor coletado. */
async function seedPublished(rows: Seed[], locationId = ids.locationA1) {
  const createdBy = locationId === ids.locationB1 ? userB : userId;
  const posts = rows.map((r) => ({
    id: randomUUID(),
    locationId,
    caption: r.caption ?? 'Legenda do post',
    createdBy,
  }));
  await db.post.createMany({ data: posts });
  const targets = rows.map((r, i) => ({
    id: randomUUID(),
    postId: posts[i]!.id,
    locationId,
    accountId: r.accountId,
    platform: PLATFORM_OF.get(r.accountId) ?? (r.accountId === ig ? 'INSTAGRAM' : 'FACEBOOK'),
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
      locationId,
      stage: 'T24H' as const,
      collectedAt: new Date(r.publishedAt.getTime() + 24 * HOUR),
      reach: r.reach,
      views: r.views !== undefined ? r.views : r.reach === null ? null : r.reach * 2,
      likes: r.likes,
      comments: r.likes === null ? null : 1,
    })),
  });
}

/** Instante de `day` do mês às `hour`:`minute` em São Paulo (UTC−3, sem horário de verão). */
const spInstant = (month: string, day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, day, hour + 3, minute));

const sent: MailMessage[] = [];
let mailFailure: Error | null = null;
/** Falha só para este destino (envio parcial). */
let failFor: string | null = null;

const jobsFor = async (locationIds: string[]) =>
  (await queue.getJobs(['waiting', 'delayed', 'completed', 'failed', 'active', 'prioritized'])).filter((j) =>
    locationIds.includes(j.data.locationId),
  );

/** Job em memória com o `updateData` do BullMQ: o progresso gravado vale nas tentativas seguintes. */
function fakeJob(data: MonthlyReportJob) {
  const job = {
    id: randomUUID(),
    name: MONTHLY_REPORT_JOB,
    data,
    attemptsMade: 0,
    opts: { ...REPORT_JOB_OPTIONS },
    updateData: (next: MonthlyReportJob) => {
      job.data = next;
      return Promise.resolve();
    },
  };
  return job;
}

/** Roda o job como o worker faria, com a tentativa dada (o BullMQ real fica parado neste teste). */
const runFake = (job: ReturnType<typeof fakeJob>, attemptsMade = 0) => {
  job.attemptsMade = attemptsMade;
  return worker.get(ReportsProcessor).process(job as unknown as Job<MonthlyReportJob>);
};
const runJob = (data: MonthlyReportJob, attemptsMade = 0) => runFake(fakeJob(data), attemptsMade);

async function enable(locationId: string, recipients: string[]) {
  await db.reportSettings.upsert({
    where: { locationId },
    create: {
      locationId,
      enabled: true,
      recipients,
      updatedBy: locationId === ids.locationB1 ? userB : userId,
    },
    update: { enabled: true, recipients },
  });
}

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  await redis.flushdb();
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
  Object.assign(process.env, testEnv());
  worker = await createWorker();
  // O consumidor real fica parado: os jobs rodam pela mão do teste (tentativa a tentativa).
  await worker.get(ReportsProcessor).worker.close();
  await redis.set(LOCK_KEY, 'outra-instancia', 'PX', 30 * 60_000);
  scheduler = await createScheduler();
  queue = scheduler.get<Queue<MonthlyReportJob>>(getQueueToken(REPORTS_QUEUE));
  vi.spyOn(worker.get(MailAdapter), 'send').mockImplementation(async (message) => {
    if (mailFailure) throw mailFailure;
    if (failFor === message.to) throw new Error('SMTP recusou');
    sent.push(message);
  });
});

beforeEach(async () => {
  const keep = await redis.get(LOCK_KEY);
  await redis.flushdb();
  if (keep) await redis.set(LOCK_KEY, keep, 'PX', 30 * 60_000);
  await queue.obliterate({ force: true });
  sent.length = 0;
  mailFailure = null;
  failFor = null;
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  userB = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationB1 } })).userId;
  ig = await newAccount(ids.locationA1, 'INSTAGRAM');
  fb = await newAccount(ids.locationA1, 'FACEBOOK');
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

describe('PDF mensal', () => {
  it('[REL-03.1][REL-03.2][MTY-03.1][MTY-03.2] PDF do mês com os números da página Estatísticas e o top 5, com TikTok', async () => {
    const month = lastMonth();
    const tt = await newAccount(ids.locationA1, 'TIKTOK');
    await seedPublished([
      // TikTok sem alcance: entra na taxa pelas visualizações e no top 5 com o nome em pt-BR.
      { accountId: tt, publishedAt: spInstant(month, 5, 12), reach: null, views: 3_000, likes: 50 },
      {
        accountId: ig,
        publishedAt: spInstant(month, 3, 10),
        reach: 1_200,
        likes: 80,
        caption: 'Post campeão',
      },
      { accountId: fb, publishedAt: spInstant(month, 10, 15), reach: 900, likes: 30 },
      { accountId: ig, publishedAt: spInstant(month, 20, 9), reach: null, likes: null },
      // Fora do mês (último minuto do mês anterior, no fuso): não entra.
      {
        accountId: ig,
        publishedAt: spInstant(
          addMonths(month, -1),
          Number(lastDayOf(addMonths(month, -1)).slice(8)),
          23,
          59,
        ),
        reach: 5_000,
        likes: 500,
      },
    ]);
    await db.accountMetricsDaily.create({
      data: {
        accountId: ig,
        locationId: ids.locationA1,
        date: new Date(`${month}-28`),
        followers: 4_321,
        collectedAt: new Date(),
      },
    });
    const api = await as('VIEWER');

    const res = await api.pdf(month);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe(
      `attachment; filename="relatorio-clinica-a1-${month}.pdf"`,
    );
    const text = pdfText(res.body as Buffer);

    const overview = (await api.overview(`${month}-01`, lastDayOf(month))).body as MetricsOverviewResponse;
    expect(overview.kpis.posts.value).toBe(4);
    // Σ engajamento ÷ Σ base: (81 + 31 + 51) ÷ (1.200 + 900 + 3.000).
    expect(overview.kpis.engagementRate.value).toBeCloseTo((81 + 31 + 51) / (1_200 + 900 + 3_000), 12);
    expect(text).toContain('TikTok');
    for (const kpi of ['posts', 'reach', 'views', 'engagement', 'engagementRate', 'followers'] as const) {
      expect(text, kpi).toContain(formatKpi(kpi, overview.kpis[kpi].value));
    }
    expect(text).toContain(formatCount(1_200 + 900));
    expect(text).toContain('Post campeão');
    expect(text).toContain('Clínica A1');
    expect(text.some((t) => t.startsWith('Agência A '))).toBe(true);
    expect(text.some((t) => t.includes(SOURCES_TEXT))).toBe(true);
    expect(text).not.toContain(NO_POSTS_TEXT);
  });

  it('[REL-03.3] mês sem posts gera o PDF com "Nenhum post publicado neste mês"', async () => {
    const res = await (await as()).pdf(addMonths(thisMonth(), -5));
    expect(res.status).toBe(200);
    const text = pdfText(res.body as Buffer);
    expect(text).toContain(NO_POSTS_TEXT);
    expect(text).toContain('0');
  });

  it('[MTY-02.1] visualizações diárias da conta do YouTube entram no PDF, sem o texto de vazio', async () => {
    const month = addMonths(thisMonth(), -3);
    const yt = await newAccount(ids.locationA1, 'YOUTUBE');
    await db.accountMetricsDaily.createMany({
      data: [
        {
          accountId: yt,
          locationId: ids.locationA1,
          date: new Date(`${month}-10`),
          views: 7_654,
          collectedAt: new Date(),
        },
        {
          accountId: yt,
          locationId: ids.locationA1,
          date: new Date(`${month}-11`),
          views: 1_000,
          collectedAt: new Date(),
        },
      ],
    });
    const res = await (await as()).pdf(month);
    expect(res.status).toBe(200);
    const text = pdfText(res.body as Buffer);
    expect(text).toContain('7.654');
    expect(text).not.toContain(NO_DAILY_TEXT);
    // Mês sem alcance nem visualizações da conta: o texto de vazio.
    expect(pdfText((await (await as()).pdf(addMonths(thisMonth(), -6))).body as Buffer)).toContain(
      NO_DAILY_TEXT,
    );
  });

  it('[REL-03.1] mês fora da janela ou malformado → 400 VALIDATION_ERROR', async () => {
    const api = await as();
    for (const month of [addMonths(thisMonth(), 1), addMonths(thisMonth(), -13), '2027-13', '2027-1', 'x']) {
      const res = await api.pdf(month);
      expect(res.status, month).toBe(400);
    }
  });

  it('[REL-03.4] mês com 300 destinos publicados em até 10 s', async () => {
    const month = lastMonth();
    await seedPublished(
      Array.from({ length: 300 }, (_, i) => ({
        accountId: i % 2 === 0 ? ig : fb,
        publishedAt: spInstant(month, (i % 28) + 1, 8 + (i % 12)),
        reach: 100 + i,
        likes: i % 50,
        caption: `Post ${i}`,
      })),
    );
    const api = await as();
    const started = performance.now();
    const res = await api.pdf(month);
    const elapsed = performance.now() - started;
    expect(res.status).toBe(200);
    expect(elapsed).toBeLessThan(10_000);
    expect(pdfText(res.body as Buffer)).toContain('300');
  });
});

describe('configurações do envio', () => {
  it('[REL-04.1][REL-04.5] padrão desligado; o MANAGER liga com 1 a 5 e-mails; auditoria sem os e-mails', async () => {
    const api = await as();
    expect((await api.settings()).body).toEqual({ enabled: false, recipients: [], lastDelivery: null });
    const res = await api.put({
      enabled: true,
      recipients: ['cliente@clinica.example', 'outro@clinica.example'],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({
      enabled: true,
      recipients: ['cliente@clinica.example', 'outro@clinica.example'],
      lastDelivery: null,
    });
    const audit = await db.auditLog.findFirstOrThrow({
      where: { locationId: ids.locationA1, action: 'report.settings_updated' },
    });
    expect(JSON.stringify(audit.data)).not.toContain('clinica.example');
    expect(audit.data).toMatchObject({ after: { enabled: true, recipientsCount: 2 } });
  });

  it('[REL-04.1] validação: ligado sem destino, mais de 5, repetidos ou inválidos → 400', async () => {
    const api = await as();
    const emails = (n: number) => Array.from({ length: n }, (_, i) => `c${i}@clinica.example`);
    for (const body of [
      { enabled: true, recipients: [] },
      { enabled: true, recipients: emails(6) },
      { enabled: true, recipients: ['a@clinica.example', 'a@clinica.example'] },
      { enabled: true, recipients: ['não é e-mail'] },
      { enabled: true },
      { enabled: true, recipients: emails(1), extra: 1 },
    ]) {
      const res = await api.put(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect((await api.put({ enabled: false, recipients: [] })).status).toBe(200);
  });

  it('[REL-05.1] EDITOR vê as configurações e baixa o PDF, mas não configura nem envia (403)', async () => {
    const api = await as('EDITOR');
    expect((await api.settings()).status).toBe(200);
    expect((await api.pdf(lastMonth())).status).toBe(200);
    const put = await api.put({ enabled: true, recipients: ['c@clinica.example'] });
    expect(put.status).toBe(403);
    expect(put.body.error.code).toBe('FORBIDDEN');
    const send = await api.send({ month: lastMonth() });
    expect(send.status).toBe(403);
    expect(await db.reportSettings.count({ where: { locationId: ids.locationA1 } })).toBe(0);
  });
});

describe('enviar agora', () => {
  it('[REL-04.4] sem destinos → 409 REPORT_NO_RECIPIENTS', async () => {
    const res = await (await as()).send({ month: lastMonth() });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('REPORT_NO_RECIPIENTS');
  });

  it('[REL-04.4][REL-04.5][REL-04.6] 202, job só com ids, e-mail com o PDF a cada destino e o último envio', async () => {
    const api = await as();
    await api.put({ enabled: false, recipients: ['um@clinica.example', 'dois@outra.example'] });
    const month = lastMonth();
    const res = await api.send({ month });
    expect(res.status).toBe(202);
    const { deliveryId } = res.body as { deliveryId: string };
    const [job] = await jobsFor([ids.locationA1]);
    expect(job!.id).toBe(`report-manual-${deliveryId}`);
    expect(job!.data).toEqual({
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      month,
      kind: 'MANUAL',
      deliveryId,
    });

    const logs = [vi.spyOn(Logger.prototype, 'log'), vi.spyOn(Logger.prototype, 'warn')];
    expect(await runJob(job!.data)).toBe('SENT');
    expect(sent.map((m) => m.to).sort()).toEqual(['dois@outra.example', 'um@clinica.example']);
    expect(sent[0]!.subject).toMatch(/^Relatório de .+ de \d{4} — Clínica A1$/);
    expect(sent[0]!.attachments).toEqual([
      expect.objectContaining({
        filename: `relatorio-clinica-a1-${month}.pdf`,
        contentType: 'application/pdf',
      }),
    ]);
    expect(sent[0]!.text).toContain('PDF anexo');
    for (const spy of logs) {
      expect(JSON.stringify(spy.mock.calls)).not.toMatch(/um@|dois@/);
      spy.mockRestore();
    }

    const delivery = await db.reportDelivery.findUniqueOrThrow({ where: { id: deliveryId } });
    expect(delivery).toMatchObject({
      kind: 'MANUAL',
      status: 'SENT',
      recipientsCount: 2,
      requestedBy: userId,
    });
    const settings = (await api.settings()).body as ReportSettingsResponse;
    expect(settings.lastDelivery).toMatchObject({ month, kind: 'MANUAL', status: 'SENT', failedAt: null });
    expect(settings.lastDelivery!.sentAt).not.toBeNull();
    const audit = await db.auditLog.findFirstOrThrow({
      where: { entityId: deliveryId, action: 'report.sent' },
    });
    expect(JSON.stringify(audit.data)).not.toContain('@');
  });
});

describe('envio automático', () => {
  const sweep = (now: Date) => scheduler.get(ReportsSweepService).runIfDue(now);

  it('[REL-04.2] antes das 08:00 do dia 1º não envia; depois, um job por sub-conta e mês, com o tenant', async () => {
    const month = thisMonth();
    const previous = addMonths(month, -1);
    await enable(ids.locationA1, ['cliente@clinica.example']);
    await enable(ids.locationB1, ['b@clinica.example']);
    await enable(ids.locationA2, ['a2@clinica.example']);
    await db.location.update({ where: { id: ids.locationA2 }, data: { status: 'ARCHIVED' } });

    await sweep(spInstant(month, 1, 7, 30));
    expect(await jobsFor([ids.locationA1, ids.locationB1, ids.locationA2])).toHaveLength(0);

    await sweep(spInstant(month, 1, 8, 5));
    const jobs = await jobsFor([ids.locationA1, ids.locationB1, ids.locationA2]);
    expect(jobs.map((j) => j.data).sort((a, b) => a.agencyId.localeCompare(b.agencyId))).toEqual(
      [
        { agencyId: ids.agencyA, locationId: ids.locationA1, month: previous, kind: 'AUTO' },
        { agencyId: ids.agencyB, locationId: ids.locationB1, month: previous, kind: 'AUTO' },
      ].sort((a, b) => a.agencyId.localeCompare(b.agencyId)),
    );
    expect(jobs.find((j) => j.data.locationId === ids.locationA1)!.id).toBe(
      `report-${ids.locationA1}-${previous}`,
    );
    expect(
      await redis.exists(`scheduler:reports-sweep:${Math.floor(spInstant(month, 1, 8, 5).getTime() / HOUR)}`),
    ).toBe(1);
  });

  it('[REL-04.2] dois ciclos e dois workers: um envio só por sub-conta e mês', async () => {
    const month = thisMonth();
    await enable(ids.locationA1, ['cliente@clinica.example', 'socio@clinica.example']);
    await sweep(spInstant(month, 1, 8, 5));
    await sweep(spInstant(month, 1, 9, 5));
    const jobs = await jobsFor([ids.locationA1]);
    expect(jobs).toHaveLength(1);

    // Dois workers com o mesmo job ao mesmo tempo (ex.: o job voltou depois de um reinício).
    const outcomes = await Promise.all([runJob(jobs[0]!.data), runJob(jobs[0]!.data)]);
    expect(outcomes.sort()).toEqual(['ALREADY_DONE', 'SENT']);
    expect(sent.map((m) => m.to).sort()).toEqual(['cliente@clinica.example', 'socio@clinica.example']);
    const rows = await db.reportDelivery.findMany({ where: { locationId: ids.locationA1 } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'AUTO', status: 'SENT', recipientsCount: 2, requestedBy: null });

    // Sem o job na fila (removido), a entrega registrada impede outro envio do mesmo mês.
    await queue.obliterate({ force: true });
    await sweep(spInstant(month, 1, 10, 5));
    expect(await jobsFor([ids.locationA1])).toHaveLength(0);
    expect(await runJob(jobs[0]!.data)).toBe('ALREADY_DONE');
    expect(sent).toHaveLength(2);
  });

  it('[REL-04.3] falha do e-mail: novas tentativas (1, 5, 15 min) e, esgotadas, FAILED com a data', async () => {
    expect(REPORT_JOB_OPTIONS.attempts).toBe(4);
    expect([1, 2, 3].map(reportBackoff)).toEqual([60_000, 300_000, 900_000]);
    await enable(ids.locationA1, ['cliente@clinica.example']);
    mailFailure = new Error('SMTP fora');
    const data: MonthlyReportJob = {
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      month: lastMonth(),
      kind: 'AUTO',
    };
    for (const attemptsMade of [0, 1, 2]) {
      await expect(runJob(data, attemptsMade)).rejects.toThrow('SMTP fora');
      const row = await db.reportDelivery.findFirstOrThrow({ where: { locationId: ids.locationA1 } });
      expect(row).toMatchObject({ status: 'PENDING', attempts: attemptsMade + 1, failedAt: null });
    }
    await expect(runJob(data, 3)).rejects.toThrow('SMTP fora');
    const row = await db.reportDelivery.findFirstOrThrow({ where: { locationId: ids.locationA1 } });
    expect(row).toMatchObject({ status: 'FAILED', attempts: 3 });
    expect(row.failedAt).not.toBeNull();
    expect(await db.auditLog.count({ where: { entityId: row.id, action: 'report.failed' } })).toBe(1);
    const settings = (await (await as()).settings()).body as ReportSettingsResponse;
    expect(settings.lastDelivery).toMatchObject({ kind: 'AUTO', status: 'FAILED', sentAt: null });
    expect(settings.lastDelivery!.failedAt).toBe(row.failedAt!.toISOString());

    // A falha registrada também impede a varredura de reenviar o mês.
    mailFailure = null;
    await sweep(spInstant(thisMonth(), 2, 9));
    expect(await jobsFor([ids.locationA1])).toHaveLength(0);
  });

  it('[REL-04.3] nova tentativa pula os destinos que já receberam; o job guarda só posições', async () => {
    await enable(ids.locationA1, ['um@clinica.example', 'dois@clinica.example', 'tres@clinica.example']);
    failFor = 'dois@clinica.example';
    const job = fakeJob({
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      month: lastMonth(),
      kind: 'AUTO',
    });

    await expect(runFake(job, 0)).rejects.toThrow('SMTP recusou');
    expect(sent.map((m) => m.to)).toEqual(['um@clinica.example']);
    expect(job.data.sent).toEqual({ digest: expect.stringMatching(/^[0-9a-f]{16}$/), indexes: [0] });
    expect(JSON.stringify(job.data)).not.toContain('@');

    failFor = null;
    expect(await runFake(job, 1)).toBe('SENT');
    expect(sent.map((m) => m.to)).toEqual([
      'um@clinica.example',
      'dois@clinica.example',
      'tres@clinica.example',
    ]);
    expect(job.data.sent!.indexes).toEqual([0, 1, 2]);
    const row = await db.reportDelivery.findFirstOrThrow({ where: { locationId: ids.locationA1 } });
    expect(row).toMatchObject({ status: 'SENT', attempts: 1, recipientsCount: 3 });
  });

  it('[REL-04.3] lista de destinos mudada entre as tentativas: envia a todos da lista nova', async () => {
    await enable(ids.locationA1, ['um@clinica.example', 'dois@clinica.example']);
    failFor = 'dois@clinica.example';
    const job = fakeJob({
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      month: lastMonth(),
      kind: 'AUTO',
    });
    await expect(runFake(job, 0)).rejects.toThrow('SMTP recusou');

    failFor = null;
    await enable(ids.locationA1, ['novo@clinica.example', 'dois@clinica.example']);
    sent.length = 0;
    expect(await runFake(job, 1)).toBe('SENT');
    expect(sent.map((m) => m.to)).toEqual(['novo@clinica.example', 'dois@clinica.example']);
  });

  it('[REL-04.2] envio ligado no meio do mês não manda o mês anterior; atraso até o dia 3 ainda manda', async () => {
    const month = thisMonth();
    await enable(ids.locationA1, ['cliente@clinica.example']);
    await sweep(spInstant(month, 15, 10));
    await sweep(spInstant(month, 4, 0, 5));
    expect(await jobsFor([ids.locationA1])).toHaveLength(0);

    await sweep(spInstant(month, 3, 23, 30));
    const jobs = await jobsFor([ids.locationA1]);
    expect(jobs.map((j) => j.data)).toEqual([
      { agencyId: ids.agencyA, locationId: ids.locationA1, month: addMonths(month, -1), kind: 'AUTO' },
    ]);
  });

  it('[REL-04.2] desligado depois de enfileirar: o worker não envia', async () => {
    await enable(ids.locationA1, ['cliente@clinica.example']);
    await db.reportSettings.update({ where: { locationId: ids.locationA1 }, data: { enabled: false } });
    const outcome = await runJob({
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      month: lastMonth(),
      kind: 'AUTO',
    });
    expect(outcome).toBe('SKIPPED');
    expect(sent).toHaveLength(0);
    expect(await db.reportDelivery.count({ where: { locationId: ids.locationA1 } })).toBe(0);
  });
});

describe('isolamento e limites', () => {
  it('[REL-05.2] sub-conta de outra agência → 404 em todas as rotas, sem escrever nada', async () => {
    await enable(ids.locationB1, ['b@clinica.example']);
    const api = await as('MANAGER', ids.locationB1);
    for (const res of [
      await api.pdf(lastMonth()),
      await api.settings(),
      await api.put({ enabled: false, recipients: [] }),
      await api.send({ month: lastMonth() }),
    ]) {
      expect(res.status).toBe(404);
    }
    expect(await db.reportDelivery.count({ where: { locationId: ids.locationB1 } })).toBe(0);
    expect(
      (await db.reportSettings.findUniqueOrThrow({ where: { locationId: ids.locationB1 } })).enabled,
    ).toBe(true);
  });

  it('[REL-05.3] limite `reports`: a 11ª em um minuto → 429 RATE_LIMITED com Retry-After', async () => {
    const api = await as();
    const month = addMonths(thisMonth(), -6);
    for (let i = 0; i < 10; i++) expect((await api.pdf(month)).status).toBe(200);
    const res = await api.pdf(month);
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBeDefined();
    expect(JSON.parse((res.body as Buffer).toString()).error.code).toBe('RATE_LIMITED');
  });
});
