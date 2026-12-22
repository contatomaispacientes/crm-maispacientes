/**
 * Importação do histórico das redes (spec 15, tarefa 4) com Postgres, RLS, Redis e RustFS reais e o
 * adapter de métricas falso: rotas, passos da importação (páginas, capa, métricas, série diária),
 * deduplicação, cancelamento, retomada pelo scheduler, erros, importação automática ao conectar e
 * detecção diária de novos posts nativos. O consumidor da fila fica fechado: os passos rodam pelo
 * processor, na ordem do teste.
 */
import { randomUUID } from 'node:crypto';
import {
  HISTORY_IMPORT_FAILURE_MESSAGES,
  type HistoryImportView,
  normalizeSearch,
  type SocialPlatform,
} from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { type Job, type Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createScheduler, createWorker } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import type { SafeFetchDeps } from '../../src/integrations/fetch/safe-fetch';
import { FakeInsights } from '../../src/integrations/social/insights/fake.insights';
import { InsightsRegistry } from '../../src/integrations/social/insights/insights-registry';
import type { NativePost } from '../../src/integrations/social/insights/social-insights';
import {
  HISTORY_ACCOUNT_DAYS_JOB,
  HISTORY_DETECT_JOB,
  HISTORY_PAGE_JOB,
  HISTORY_QUEUE,
  historyStepJobId,
} from '../../src/modules/history/history-queue';
import { HISTORY_SAFE_FETCH_DEPS, HISTORY_PAGE_SIZE } from '../../src/modules/history/history-runner.service';
import { HISTORY_DAYS_WINDOW, HISTORY_DAYS_WINDOWS } from '../../src/modules/history/history-store';
import { HistoryProcessor } from '../../src/modules/history/history.processor';
import { MetricsCollectService } from '../../src/modules/metrics/collect.service';
import { METRICS_QUEUE } from '../../src/modules/metrics/metrics-queue';
import { MetricsProcessor } from '../../src/modules/metrics/metrics.processor';
import { MetricsSweepService } from '../../src/modules/scheduling/metrics-sweep';
import { LOCK_KEY } from '../../src/modules/scheduling/scheduler-keys';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET, TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

const PROVIDER_ENV = {
  META_APP_ID: '1234567890',
  META_APP_SECRET: 'segredo-do-app-meta-so-para-testes',
  META_FACEBOOK_CONFIG_ID: '1111',
  META_INSTAGRAM_CONFIG_ID: '2222',
  TIKTOK_CLIENT_KEY: 'tiktok-client-key',
  TIKTOK_CLIENT_SECRET: 'segredo-do-app-tiktok-so-para-testes',
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });
/** Assinatura PNG: o servidor confere o tipo pelos bytes, não pelo cabeçalho. */
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 7),
]);

let app: INestApplication;
let worker: INestApplicationContext;
let scheduler: INestApplicationContext;
let redis: Redis;
let db: PrismaClient;
let queue: Queue;
let metricsQueue: Queue;
let ids: TenantFixture;
let manager: string;
let owner: string;
let ig: FakeInsights;
let tt: FakeInsights;
let igAccount: string;
/** Capas servidas pelo "CDN" falso, por caminho. */
const covers = new Map<string, Buffer>();

const api = () => request(app.getHttpServer());
const tokenOf = (sub: string, agencyRole: 'MEMBER' | 'OWNER' = 'MEMBER', agencyId = ids.agencyA) =>
  `Bearer ${new JwtService().sign(
    { sub, agencyId, agencyRole, scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  )}`;
const bearer = () => tokenOf(manager);
const base = (locationId = ids.locationA1) => `/api/v1/locations/${locationId}`;

const startImport = (accountId: string, body: object = { months: 12 }, locationId = ids.locationA1) =>
  api()
    .post(`${base(locationId)}/social-accounts/${accountId}/history-imports`)
    .set('Authorization', bearer())
    .send(body);
const cancelImport = (importId: string, locationId = ids.locationA1) =>
  api()
    .post(`${base(locationId)}/history-imports/${importId}/cancel`)
    .set('Authorization', bearer());
const listImports = (locationId = ids.locationA1) =>
  api()
    .get(`${base(locationId)}/history-imports`)
    .set('Authorization', bearer());

const processor = () => worker.get(HistoryProcessor);
const metricsProcessor = () => worker.get(MetricsProcessor);
const historyJob = (importId: string, locationId = ids.locationA1, name = HISTORY_PAGE_JOB) =>
  ({
    id: randomUUID(),
    name,
    data: { agencyId: ids.agencyA, locationId, importId },
  }) as Job;
const step = (importId: string, locationId = ids.locationA1) =>
  processor().process(historyJob(importId, locationId)) as Promise<string>;

/**
 * Roda os passos como o worker faria, até a importação parar de avançar. As janelas do histórico
 * diário (`DAYS`) ficam fora da lista devolvida: os testes delas contam à parte.
 */
async function drive(importId: string, locationId = ids.locationA1): Promise<string[]> {
  const outcomes: string[] = [];
  for (let i = 0; i < 400; i++) {
    const outcome = await step(importId, locationId);
    if (outcome !== 'DAYS') outcomes.push(outcome);
    if (outcome !== 'PAGE' && outcome !== 'DAYS') return outcomes;
  }
  throw new Error('importação não terminou');
}

/** Roda os jobs da fila `history` com estes nomes (como o worker), até a fila esvaziar. */
async function runQueued(names: string[] = [HISTORY_DETECT_JOB]): Promise<unknown[]> {
  const outcomes: unknown[] = [];
  for (let i = 0; i < 400; i++) {
    const jobs = (await queue.getJobs(['waiting', 'prioritized', 'delayed'])).filter((job) =>
      names.includes(job.name),
    );
    if (jobs.length === 0) return outcomes;
    for (const job of jobs) {
      outcomes.push(await processor().process(job as Job));
      await job.remove();
    }
  }
  throw new Error('fila não esvaziou');
}

const importRow = (id: string) => db.historyImport.findUniqueOrThrow({ where: { id } });
const nativeTargets = (accountId: string) =>
  db.postTarget.findMany({
    where: { accountId, post: { native: true } },
    include: { post: true, metrics: true, snapshots: true },
    orderBy: { publishedAt: 'desc' },
  });

let seq = 0;
function native(ageMs: number, extra: Partial<NativePost> = {}): NativePost {
  seq += 1;
  return {
    externalId: `nativo-${seq}-${randomUUID()}`,
    publishedAt: new Date(Date.now() - ageMs),
    caption: `Post antigo ${seq} com Acentuação`,
    format: 'PHOTO',
    permalink: `https://www.instagram.com/p/${seq}/`,
    coverUrl: null,
    metrics: null,
    ...extra,
  };
}

async function newAccount(platform: SocialPlatform = 'INSTAGRAM', locationId = ids.locationA1) {
  const createdBy = (await db.locationUser.findFirst({ where: { locationId } }))?.userId ?? owner;
  const tiktok = platform === 'TIKTOK';
  const grant = await db.socialGrant.create({
    data: {
      locationId,
      authProvider: tiktok ? 'TIKTOK' : 'META_FACEBOOK',
      externalUserId: `pessoa-${randomUUID()}`,
      status: 'ACTIVE',
      accessTokenEnc: cipher.encrypt('token-secreto-do-grant'),
      scopes: ['escopo'],
      createdByUserId: createdBy,
    },
  });
  const row = await db.socialAccount.create({
    data: {
      locationId,
      grantId: grant.id,
      platform,
      authProvider: tiktok ? 'TIKTOK' : 'META_FACEBOOK',
      type: tiktok ? 'TIKTOK_PROFILE' : platform === 'FACEBOOK' ? 'FACEBOOK_PAGE' : 'INSTAGRAM_BUSINESS',
      externalId: `conta-${randomUUID()}`,
      name: 'Conta da clínica',
      accessTokenEnc: platform === 'FACEBOOK' ? cipher.encrypt('token-da-pagina') : null,
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
      connectedByUserId: createdBy,
    },
  });
  return row.id;
}

/** Destino publicado pelo próprio sistema, com o id da rede. */
async function seedSystemPublished(
  accountId: string,
  externalId: string,
  publishedAt: Date,
  platform: SocialPlatform = 'INSTAGRAM',
) {
  const post = await db.post.create({
    data: { locationId: ids.locationA1, caption: 'Publicado pelo CRM', createdBy: manager },
  });
  return db.postTarget.create({
    data: {
      postId: post.id,
      locationId: ids.locationA1,
      accountId,
      platform,
      format: 'PHOTO',
      status: 'PUBLISHED',
      attempt: 1,
      runAt: publishedAt,
      publishedAt,
      externalId,
    },
  });
}

async function startedImport(accountId = igAccount, months = 12): Promise<HistoryImportView> {
  const res = await startImport(accountId, { months });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return res.body as HistoryImportView;
}

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  Object.assign(process.env, testEnv());
  // Outra "instância" fica com a trava: o laço deste scheduler não varre por conta própria.
  await redis.set(LOCK_KEY, 'outra-instancia', 'PX', 30 * 60_000);
  worker = await createWorker();
  // Os passos rodam pelo processor, na ordem do teste; a fila só é conferida. Fechar (e não pausar)
  // os consumidores: pausado, a busca bloqueante já em curso ainda pegaria o próximo job.
  await processor().worker.close();
  await metricsProcessor().worker.close();
  scheduler = await createScheduler();
  app = await createTestApi(PROVIDER_ENV);
  await whenRedisReady(app.get(REDIS));
  queue = worker.get<Queue>(getQueueToken(HISTORY_QUEUE));
  metricsQueue = worker.get<Queue>(getQueueToken(METRICS_QUEUE));
  const deps: SafeFetchDeps = {
    lookup: () => Promise.resolve([{ address: '93.184.216.34', family: 4 as const }]),
    request: ({ url }) => {
      const bytes = covers.get(url.pathname);
      return Promise.resolve({
        status: bytes ? 200 : 404,
        headers: bytes ? { 'content-length': String(bytes.byteLength) } : {},
        body: (async function* () {
          if (bytes) yield new Uint8Array(bytes);
        })(),
        destroy: () => undefined,
      });
    },
  };
  Object.assign(worker.get<SafeFetchDeps>(HISTORY_SAFE_FETCH_DEPS), deps);
});

beforeEach(async () => {
  await queue.obliterate({ force: true });
  await metricsQueue.obliterate({ force: true });
  const keys = await redis.keys('scheduler:metrics-sweep:*');
  if (keys.length > 0) await redis.del(...keys);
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
      },
    })
  ).id;
  ig = worker.get(InsightsRegistry).get('INSTAGRAM') as FakeInsights;
  tt = worker.get(InsightsRegistry).get('TIKTOK') as FakeInsights;
  ig.reset();
  tt.reset();
  covers.clear();
  igAccount = await newAccount('INSTAGRAM');
});

afterAll(async () => {
  // Nada parado para a retomada dos próximos arquivos (o banco é compartilhado).
  await db.historyImport.updateMany({
    where: { status: { in: ['QUEUED', 'RUNNING'] } },
    data: { status: 'CANCELED', finishedAt: new Date() },
  });
  await queue.obliterate({ force: true });
  await metricsQueue.obliterate({ force: true });
  await app.close();
  await scheduler.close();
  await worker.close();
  await redis.del(LOCK_KEY);
  redis.disconnect();
  await db.$disconnect();
});

describe('[HIS-01] iniciar e acompanhar', () => {
  it('[HIS-01.1][HIS-05.3][HIS-05.5] iniciar responde 202, grava QUEUED e enfileira a primeira página com tenant na fila history', async () => {
    const view = await startedImport(igAccount, 6);
    expect(view).toMatchObject({ accountId: igAccount, status: 'QUEUED', auto: false, postsFound: 0 });
    const row = await importRow(view.id);
    expect(row).toMatchObject({ requestedBy: manager, locationId: ids.locationA1, auto: false });
    const jobs = await queue.getJobs(['prioritized', 'waiting']);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.name).toBe(HISTORY_PAGE_JOB);
    expect(jobs[0]!.data).toEqual({ agencyId: ids.agencyA, locationId: ids.locationA1, importId: view.id });
    expect(jobs[0]!.id).toBe(historyStepJobId(view.id, row.updatedAt));
    // Fila própria: nada na `metrics` da coleta (HIS-05.5).
    expect(await metricsQueue.getJobs(['prioritized', 'waiting', 'delayed'])).toHaveLength(0);
    const audit = await db.auditLog.findFirst({
      where: { action: 'history_import.started', entityId: view.id },
    });
    expect(audit).toMatchObject({ userId: manager, locationId: ids.locationA1 });
  });

  it('[HIS-01.4] segunda importação da mesma conta em andamento → 409 HISTORY_IMPORT_RUNNING', async () => {
    await startedImport();
    const res = await startImport(igAccount);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('HISTORY_IMPORT_RUNNING');
  });

  it('[HIS-01.1] conta que não está ACTIVE → 409 ACCOUNT_NOT_ACTIVE; período fora da lista → 400', async () => {
    await db.socialAccount.update({ where: { id: igAccount }, data: { status: 'NEEDS_REAUTH' } });
    const res = await startImport(igAccount);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ACCOUNT_NOT_ACTIVE');
    const bad = await startImport(igAccount, { months: 5 });
    expect(bad.status).toBe(400);
  });

  it('[HIS-01.7] VIEWER vê o andamento mas não importa nem cancela', async () => {
    const view = await startedImport();
    await db.locationUser.updateMany({ where: { userId: manager }, data: { role: 'VIEWER' } });
    expect((await startImport(igAccount)).status).toBe(403);
    expect((await cancelImport(view.id)).status).toBe(403);
    const list = await listImports();
    expect(list.status).toBe(200);
    expect(list.body.items.map((i: HistoryImportView) => i.id)).toEqual([view.id]);
  });

  it('[HIS-01.2] "Importar todas" da sub-conta pula a conta com importação em andamento', async () => {
    const other = await newAccount('INSTAGRAM');
    await newAccount('INSTAGRAM').then((id) =>
      db.socialAccount.update({ where: { id }, data: { status: 'DISCONNECTED', grantId: null } }),
    );
    await startedImport(igAccount);
    const res = await api()
      .post(`${base()}/history-imports`)
      .set('Authorization', bearer())
      .send({ months: 3 });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ started: 1, skipped: 1 });
    expect(await db.historyImport.count({ where: { accountId: other } })).toBe(1);
  });

  it('[HIS-01.2][HIS-05.1] "Importar todas as sub-contas": só OWNER/ADMIN, cada sub-conta no seu tenant', async () => {
    const a2Account = await newAccount('INSTAGRAM', ids.locationA2);
    const b1Account = await newAccount('INSTAGRAM', ids.locationB1);
    const member = await api()
      .post('/api/v1/agency/history-imports')
      .set('Authorization', bearer())
      .send({ months: 12 });
    expect(member.status).toBe(403);

    const res = await api()
      .post('/api/v1/agency/history-imports')
      .set('Authorization', tokenOf(owner, 'OWNER'))
      .send({ months: 12 });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ started: 2, skipped: 0 });
    const rows = await db.historyImport.findMany({
      where: { accountId: { in: [igAccount, a2Account, b1Account] } },
    });
    expect(rows.map((r) => [r.accountId, r.locationId, r.requestedBy]).sort()).toEqual(
      [
        [igAccount, ids.locationA1, owner],
        [a2Account, ids.locationA2, owner],
      ].sort(),
    );
  });

  it('[HIS-01.5] a lista traz só a última importação de cada conta', async () => {
    const first = await startedImport();
    expect((await cancelImport(first.id)).status).toBe(204);
    const second = await startedImport();
    const res = await listImports();
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([expect.objectContaining({ id: second.id, status: 'QUEUED' })]);
  });
});

describe('[HIS-02][HIS-03] passos da importação', () => {
  it('[HIS-02.1][HIS-03.1][HIS-03.4][HIS-NF1] várias páginas viram posts nativos publicados, com métricas, até DONE', async () => {
    const posts = Array.from({ length: HISTORY_PAGE_SIZE * 2 + 5 }, (_, i) => native((i + 10) * DAY));
    // Um fora do período pedido (13 meses): não entra.
    posts.push(native(400 * DAY));
    ig.nativePosts.set(igAccount, posts);
    const view = await startedImport();

    const outcomes = await drive(view.id);
    expect(outcomes).toEqual(['PAGE', 'PAGE', 'PAGE', 'DONE']);
    // Cada página enfileira a seguinte; a última, a 1ª janela do histórico diário da conta, e cada
    // janela a seguinte. Tudo na fila `history`.
    const names = (await queue.getJobs(['prioritized', 'waiting'])).map((job) => job.name).sort();
    expect(names).toEqual(
      [
        ...Array<string>(HISTORY_DAYS_WINDOWS).fill(HISTORY_ACCOUNT_DAYS_JOB),
        ...Array<string>(3).fill(HISTORY_PAGE_JOB),
      ].sort(),
    );
    expect(await metricsQueue.getJobs(['prioritized', 'waiting', 'delayed'])).toHaveLength(0);
    const row = await importRow(view.id);
    expect(row).toMatchObject({
      status: 'DONE',
      postsFound: HISTORY_PAGE_SIZE * 2 + 5,
      postsImported: HISTORY_PAGE_SIZE * 2 + 5,
      postsSkipped: 0,
      cursor: expect.any(String),
      failureMessage: null,
    });
    expect(row.daysImported).toBeGreaterThanOrEqual(89);
    expect(row.startedAt).not.toBeNull();
    expect(row.finishedAt).not.toBeNull();
    expect(ig.listCalls.every((c) => c.limit === HISTORY_PAGE_SIZE)).toBe(true);

    const targets = await nativeTargets(igAccount);
    expect(targets).toHaveLength(HISTORY_PAGE_SIZE * 2 + 5);
    const newest = posts[0]!;
    const target = targets[0]!;
    expect(target).toMatchObject({
      status: 'PUBLISHED',
      platform: 'INSTAGRAM',
      format: 'PHOTO',
      externalId: newest.externalId,
      permalink: newest.permalink,
      publishedAt: newest.publishedAt,
      runAt: newest.publishedAt,
    });
    expect(target.post).toMatchObject({
      native: true,
      status: 'PUBLISHED',
      caption: newest.caption,
      searchText: normalizeSearch(newest.caption),
      createdBy: manager,
      scheduledAt: newest.publishedAt,
    });
    // 7 dias ou mais: o valor da importação é o final (HIS-03.2).
    expect(target.metrics).toMatchObject({
      stage: 'IMPORT',
      views: 100,
      reach: 80,
      done: true,
      nextAttemptAt: null,
    });
    expect(target.snapshots).toEqual([expect.objectContaining({ stage: 'IMPORT', views: 100, saves: 3 })]);
    // Série diária da conta (90 dias) e o mais recente visto (HIS-04.1).
    expect(await db.accountMetricsDaily.count({ where: { accountId: igAccount } })).toBe(row.daysImported);
    expect((await db.metricSync.findUniqueOrThrow({ where: { accountId: igAccount } })).nativeSeenAt).toEqual(
      newest.publishedAt,
    );
  });

  it('[HIS-05.5] cada job faz poucas chamadas: páginas de 5 posts e janelas diárias de no máximo 10 dias', async () => {
    expect(HISTORY_PAGE_SIZE).toBe(5);
    expect(HISTORY_DAYS_WINDOW).toBe(10);
    ig.nativePosts.set(igAccount, []);
    const view = await startedImport();
    let days = 0;
    for (let i = 0; i < 50; i++) {
      const outcome = await step(view.id);
      if (outcome === 'DAYS') days += 1;
      if (outcome === 'DONE') break;
    }
    // Uma janela por job: a última fecha a importação.
    expect(days).toBe(HISTORY_DAYS_WINDOWS - 1);
    expect(ig.historyCalls).toHaveLength(HISTORY_DAYS_WINDOWS);
    // Dias da Meta (meia-noite do Pacífico): o horário de verão desloca uma hora.
    const spans = ig.historyCalls.map((c) => Math.round((c.until.getTime() - c.since.getTime()) / DAY));
    expect(spans.every((span) => span > 0 && span <= HISTORY_DAYS_WINDOW)).toBe(true);
    // As janelas são contíguas e cobrem os 90 dias.
    const sorted = [...ig.historyCalls].sort((a, b) => a.since.getTime() - b.since.getTime());
    sorted.slice(1).forEach((call, i) => expect(call.since).toEqual(sorted[i]!.until));
    expect(Math.round((sorted.at(-1)!.until.getTime() - sorted[0]!.since.getTime()) / DAY)).toBe(90);
    expect(await importRow(view.id)).toMatchObject({ status: 'DONE', daysImported: 90 });
  });

  it('[HIS-02.2][HIS-NF2] importar duas vezes não duplica: a segunda conta tudo como ignorado', async () => {
    ig.nativePosts.set(igAccount, [native(10 * DAY), native(20 * DAY), native(30 * DAY)]);
    await drive((await startedImport()).id);
    const second = await startedImport();
    expect(await drive(second.id)).toEqual(['PAGE', 'DONE']);
    expect(await importRow(second.id)).toMatchObject({ postsFound: 3, postsImported: 0, postsSkipped: 3 });
    expect(await nativeTargets(igAccount)).toHaveLength(3);
  });

  it('[HIS-02.2][HIS-04.3] post publicado pelo sistema não é importado de novo', async () => {
    const own = native(10 * DAY);
    await seedSystemPublished(igAccount, own.externalId, own.publishedAt);
    ig.nativePosts.set(igAccount, [own, native(11 * DAY)]);
    const view = await startedImport();
    await drive(view.id);
    expect(await importRow(view.id)).toMatchObject({ postsImported: 1, postsSkipped: 1 });
    expect(await db.postTarget.count({ where: { accountId: igAccount, externalId: own.externalId } })).toBe(
      1,
    );
  });

  it('[HIS-02.2][HIS-04.3] vídeo do Facebook publicado pelo sistema (id do vídeo) não volta como nativo (id do post da Página)', async () => {
    const fb = worker.get(InsightsRegistry).get('FACEBOOK') as FakeInsights;
    fb.reset();
    const page = await newAccount('FACEBOOK');
    const video = native(10 * DAY, {
      externalId: '100000000000001_200000000000002',
      aliasIds: ['300000000000002'],
      format: 'VIDEO',
    });
    // O publisher grava o id do vídeo devolvido pelo `POST /{page}/videos`.
    await seedSystemPublished(page, '300000000000002', video.publishedAt, 'FACEBOOK');
    fb.nativePosts.set(page, [video, native(11 * DAY)]);
    const view = await startedImport(page);
    await drive(view.id);
    expect(await importRow(view.id)).toMatchObject({ postsFound: 2, postsImported: 1, postsSkipped: 1 });
    expect(await db.postTarget.count({ where: { accountId: page, externalId: video.externalId } })).toBe(0);
  });

  it('[HIS-02.2][HIS-04.3] post do sistema ainda sem id definitivo (TikTok com publish_id, ou em envio): posts da rede a partir do envio esperam a próxima detecção', async () => {
    const account = await newAccount('TIKTOK');
    const sentAt = new Date(Date.now() - 3 * HOUR);
    const pending = await seedSystemPublished(account, 'v_pub_file~v2-1.7341', sentAt, 'TIKTOK');
    await db.postTarget.update({ where: { id: pending.id }, data: { sendStartedAt: sentAt } });
    // O vídeo do sistema já aparece na lista da rede com o id público; outro mais antigo é nativo.
    const ours = native(3 * HOUR - MINUTE, { externalId: '7450000000000000001', format: 'VIDEO' });
    const older = native(10 * DAY, { format: 'VIDEO' });
    tt.nativePosts.set(account, [ours, older]);
    const view = await startedImport(account);
    await drive(view.id);
    expect(await importRow(view.id)).toMatchObject({ postsFound: 1, postsImported: 1, postsSkipped: 0 });
    const natives = await nativeTargets(account);
    expect(natives.map((t) => t.externalId)).toEqual([older.externalId]);
    // O mais recente conhecido fica antes do envio: a detecção do dia seguinte lista o vídeo de novo.
    expect((await db.metricSync.findUniqueOrThrow({ where: { accountId: account } })).nativeSeenAt).toEqual(
      older.publishedAt,
    );

    // Instagram com um destino em envio (PUBLISHING) desde `sentAt`.
    const igPending = await seedSystemPublished(igAccount, 'x', sentAt);
    await db.postTarget.update({
      where: { id: igPending.id },
      data: { status: 'PUBLISHING', externalId: null, publishedAt: null, sendStartedAt: sentAt },
    });
    const sending = native(2 * HOUR);
    ig.nativePosts.set(igAccount, [sending, native(5 * DAY)]);
    const igView = await startedImport();
    await drive(igView.id);
    expect(await importRow(igView.id)).toMatchObject({ postsFound: 1, postsImported: 1 });
    expect((await nativeTargets(igAccount)).map((t) => t.externalId)).not.toContain(sending.externalId);
  });

  it('[HIS-02.2] TikTok: ao resolver o publish_id, o vídeo que já entrou como nativo sai do CRM e o id fica com o destino do sistema', async () => {
    const account = await newAccount('TIKTOK');
    const videoId = '7450000000000000002';
    // Importado antes da correção: o mesmo vídeo como post nativo.
    covers.set('/tt.png', PNG);
    tt.nativePosts.set(account, [
      native(2 * HOUR, { externalId: videoId, format: 'VIDEO', coverUrl: 'https://cdn.rede.example/tt.png' }),
    ]);
    await drive((await startedImport(account)).id);
    const [nativeTarget] = await nativeTargets(account);
    expect(nativeTarget!.externalId).toBe(videoId);

    const system = await seedSystemPublished(
      account,
      'v_pub_file~v2-1.7342',
      new Date(Date.now() - 2 * HOUR),
      'TIKTOK',
    );
    tt.willPost({ type: 'resolved', externalId: videoId, permalink: null });
    const collect = worker.get(MetricsCollectService);
    const job = {
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      targetId: system.id,
      stage: 'T1H' as const,
    };
    expect(await runInTenant(job, () => collect.collectPost(job))).toBe('COLLECTED');

    expect((await db.postTarget.findUniqueOrThrow({ where: { id: system.id } })).externalId).toBe(videoId);
    const retired = await db.postTarget.findUniqueOrThrow({
      where: { id: nativeTarget!.id },
      include: { post: true },
    });
    expect(retired.externalId).toBeNull();
    expect(retired.post.deletedAt).not.toBeNull();
    // A capa importada sai com ele (volta a PENDING para a limpeza diária apagar o objeto).
    expect(await db.postMedia.count({ where: { postId: retired.postId } })).toBe(0);
    expect(await db.asset.findMany({ where: { locationId: ids.locationA1, imported: true } })).toEqual([
      expect.objectContaining({ status: 'PENDING' }),
    ]);
    expect(await db.postMetric.findUniqueOrThrow({ where: { targetId: system.id } })).toMatchObject({
      stage: 'T1H',
      failures: 0,
    });
  });

  it('[HIS-02.3] post nativo removido do CRM não volta numa importação seguinte', async () => {
    const post = native(15 * DAY);
    ig.nativePosts.set(igAccount, [post]);
    await drive((await startedImport()).id);
    const [target] = await nativeTargets(igAccount);
    await db.post.update({ where: { id: target!.postId }, data: { deletedAt: new Date() } });

    const again = await startedImport();
    await drive(again.id);
    expect(await importRow(again.id)).toMatchObject({ postsImported: 0, postsSkipped: 1 });
    const rows = await db.post.findMany({ where: { locationId: ids.locationA1, native: true } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.deletedAt).not.toBeNull();
  });

  it('[HIS-02.4][HIS-02.5] capa baixada pelo servidor vira asset importado (fora da Mídia); capa inválida não é erro', async () => {
    covers.set('/capa-boa.png', PNG);
    covers.set('/grande.png', Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]));
    covers.set('/texto.png', Buffer.from('não é imagem'));
    const good = native(10 * DAY, { coverUrl: 'https://cdn.rede.example/capa-boa.png' });
    const big = native(11 * DAY, { coverUrl: 'https://cdn.rede.example/grande.png' });
    const text = native(12 * DAY, { coverUrl: 'https://cdn.rede.example/texto.png' });
    const missing = native(13 * DAY, { coverUrl: 'https://cdn.rede.example/sumiu.png' });
    ig.nativePosts.set(igAccount, [good, big, text, missing]);
    const view = await startedImport();
    expect(await drive(view.id)).toEqual(['PAGE', 'DONE']);
    expect(await importRow(view.id)).toMatchObject({ status: 'DONE', postsImported: 4 });

    const media = await db.postMedia.findMany({
      where: { locationId: ids.locationA1 },
      include: { asset: true, post: { include: { targets: true } } },
    });
    expect(media).toHaveLength(1);
    expect(media[0]).toMatchObject({ position: 0 });
    expect(media[0]!.post.targets[0]!.externalId).toBe(good.externalId);
    expect(media[0]!.asset).toMatchObject({
      imported: true,
      status: 'READY',
      mime: 'image/png',
      kind: 'IMAGE',
      sizeBytes: BigInt(PNG.byteLength),
      storageKey: `locations/${ids.locationA1}/assets/${media[0]!.assetId}`,
    });
  });

  it('[HIS-02.1] legenda acima de 65.000 caracteres é cortada', async () => {
    ig.nativePosts.set(igAccount, [native(10 * DAY, { caption: 'é'.repeat(70_000) })]);
    await drive((await startedImport()).id);
    const [target] = await nativeTargets(igAccount);
    expect(Array.from(target!.post.caption)).toHaveLength(65_000);
  });

  it('[HIS-03.2] post com menos de 7 dias segue a escada da coleta até T+7d', async () => {
    const recent = native(2 * DAY);
    ig.nativePosts.set(igAccount, [recent]);
    await drive((await startedImport()).id);
    const [target] = await nativeTargets(igAccount);
    expect(target!.metrics).toMatchObject({
      stage: 'IMPORT',
      done: false,
      nextAttemptAt: new Date(recent.publishedAt.getTime() + 7 * DAY),
    });

    const collect = worker.get(MetricsCollectService);
    const job = (stage: 'T24H' | 'T7D') => ({
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      targetId: target!.id,
      stage,
    });
    const at = new Date(recent.publishedAt.getTime() + 7 * DAY + HOUR);
    // A importação já valeu pelo T+24h: só o T+7d é devido.
    expect(await runInTenant(job('T24H'), () => collect.collectPost(job('T24H'), at))).toBe('SKIPPED');
    ig.postValues.set(recent.externalId, {
      views: 999,
      reach: 700,
      likes: 50,
      comments: 4,
      shares: 2,
      saves: 9,
    });
    expect(await runInTenant(job('T7D'), () => collect.collectPost(job('T7D'), at))).toBe('COLLECTED');
    const metric = await db.postMetric.findUniqueOrThrow({ where: { targetId: target!.id } });
    expect(metric).toMatchObject({ stage: 'T7D', views: 999, done: true });
    const stages = (await db.postMetricSnapshot.findMany({ where: { targetId: target!.id } })).map(
      (s) => s.stage,
    );
    expect(stages.sort()).toEqual(['IMPORT', 'T7D']);
  });

  it('[HIS-03.1] TikTok usa as contagens da própria lista, sem chamada extra', async () => {
    const account = await newAccount('TIKTOK');
    tt.nativePosts.set(account, [
      native(10 * DAY, {
        format: 'VIDEO',
        metrics: { views: 5000, reach: null, likes: 300, comments: 20, shares: 10, saves: null },
      }),
    ]);
    await drive((await startedImport(account)).id);
    expect(tt.postCalls).toEqual([]);
    const [target] = await nativeTargets(account);
    expect(target!.metrics).toMatchObject({ views: 5000, likes: 300, reach: null, stage: 'IMPORT' });
  });

  it('[HIS-03.4] série diária não sobrescreve o que a coleta diária gravou', async () => {
    const view = await startedImport();
    ig.nativePosts.set(igAccount, []);
    // Um dia que a coleta diária já gravou: alcance fica; visualizações vazias são preenchidas.
    const day = new Date(Date.now() - 10 * DAY).toISOString().slice(0, 10);
    ig.historyDays.set(igAccount, [
      { date: day, reach: 500, views: 900, followers: null },
      {
        date: new Date(Date.now() - 11 * DAY).toISOString().slice(0, 10),
        reach: 10,
        views: 20,
        followers: null,
      },
    ]);
    await db.accountMetricsDaily.create({
      data: {
        accountId: igAccount,
        locationId: ids.locationA1,
        date: new Date(`${day}T00:00:00.000Z`),
        reach: 7,
        views: null,
        followers: 1234,
        collectedAt: new Date(),
      },
    });
    await drive(view.id);
    const kept = await db.accountMetricsDaily.findUniqueOrThrow({
      where: { accountId_date: { accountId: igAccount, date: new Date(`${day}T00:00:00.000Z`) } },
    });
    expect(kept).toMatchObject({ reach: 7, views: 900, followers: 1234 });
    expect(await importRow(view.id)).toMatchObject({ status: 'DONE', daysImported: 2 });
  });
});

describe('[HIS-01.6][HIS-NF2] cancelar e retomar', () => {
  it('[HIS-01.6] cancelar no meio para antes da próxima página e mantém o que já entrou', async () => {
    ig.nativePosts.set(
      igAccount,
      Array.from({ length: HISTORY_PAGE_SIZE + 5 }, (_, i) => native((i + 10) * DAY)),
    );
    const view = await startedImport();
    expect(await step(view.id)).toBe('PAGE');
    const res = await cancelImport(view.id);
    expect(res.status).toBe(204);
    expect(await step(view.id)).toBe('SKIPPED');
    expect(await importRow(view.id)).toMatchObject({
      status: 'CANCELED',
      postsImported: HISTORY_PAGE_SIZE,
      failureMessage: HISTORY_IMPORT_FAILURE_MESSAGES.CANCELED,
    });
    expect(await nativeTargets(igAccount)).toHaveLength(HISTORY_PAGE_SIZE);
    expect(await db.auditLog.count({ where: { action: 'history_import.canceled', entityId: view.id } })).toBe(
      1,
    );
    // Repetir não muda nada.
    expect((await cancelImport(view.id)).status).toBe(204);
    const missing = await cancelImport(randomUUID());
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('HISTORY_IMPORT_NOT_FOUND');
  });

  it('[HIS-NF2] importação parada há mais de 15 min é retomada pelo scheduler, da última página, sem duplicar', async () => {
    ig.nativePosts.set(
      igAccount,
      Array.from({ length: HISTORY_PAGE_SIZE + 3 }, (_, i) => native((i + 10) * DAY)),
    );
    const view = await startedImport();
    expect(await step(view.id)).toBe('PAGE');
    // O worker caiu: o próximo job se perdeu.
    await queue.obliterate({ force: true });
    const stalled = new Date(Date.now() - 20 * MINUTE);
    await db.historyImport.update({ where: { id: view.id }, data: { updatedAt: stalled } });

    const sweep = scheduler.get(MetricsSweepService);
    await sweep.runIfDue(new Date());
    const keys = await redis.keys('scheduler:metrics-sweep:*');
    await redis.del(...keys);
    await sweep.runIfDue(new Date());
    const jobs = (await queue.getJobs(['prioritized', 'waiting', 'delayed'])).filter(
      (job) => (job.data as { importId?: string }).importId === view.id,
    );
    // A mesma parada nunca é retomada duas vezes.
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.id).toBe(historyStepJobId(view.id, stalled));

    expect(await processor().process(jobs[0]! as Job)).toBe('PAGE');
    expect(await drive(view.id)).toEqual(['DONE']);
    expect(await importRow(view.id)).toMatchObject({
      status: 'DONE',
      postsFound: HISTORY_PAGE_SIZE + 3,
      postsImported: HISTORY_PAGE_SIZE + 3,
    });
    expect(await nativeTargets(igAccount)).toHaveLength(HISTORY_PAGE_SIZE + 3);
  });

  it('[HIS-NF2] importação só esperando a vez na fila não ganha uma segunda sequência; passo concluído sem avançar volta', async () => {
    ig.nativePosts.set(igAccount, [native(10 * DAY)]);
    const view = await startedImport();
    // Fila longa (concorrência 1): o primeiro passo espera há mais de 15 min.
    const stalled = new Date(Date.now() - 20 * MINUTE);
    await db.historyImport.update({ where: { id: view.id }, data: { updatedAt: stalled } });
    const [waiting] = await queue.getJobs(['waiting']);
    await waiting!.remove();
    await queue.add(HISTORY_PAGE_JOB, waiting!.data, { jobId: historyStepJobId(view.id, stalled) });

    const sweep = scheduler.get(MetricsSweepService);
    const sweepAgain = async () => {
      const keys = await redis.keys('scheduler:metrics-sweep:*');
      if (keys.length > 0) await redis.del(...keys);
      await sweep.runIfDue(new Date());
    };
    await sweepAgain();
    const pending = () =>
      queue
        .getJobs(['prioritized', 'waiting', 'delayed'])
        .then((jobs) => jobs.filter((job) => (job.data as { importId?: string }).importId === view.id));
    expect(await pending()).toHaveLength(1);

    // O passo terminou sem avançar (erro inesperado): a retomada o recoloca, com o mesmo jobId.
    const manual = new Worker(HISTORY_QUEUE, null, {
      connection: queue.opts.connection,
      prefix: queue.opts.prefix,
      autorun: false,
    });
    const taken = await manual.getNextJob('teste');
    expect(taken!.id).toBe(historyStepJobId(view.id, stalled));
    await taken!.moveToFailed(new Error('falha inesperada'), 'teste', false);
    await manual.close();
    expect(await pending()).toHaveLength(0);
    await sweepAgain();
    const again = await pending();
    expect(again).toHaveLength(1);
    expect(again[0]!.id).toBe(historyStepJobId(view.id, stalled));
    expect(await drive(view.id)).toEqual(['PAGE', 'DONE']);
  });

  it('[HIS-01.5][HIS-01.6] cancelar com uma página em curso e reimportar: a cancelada para de criar posts, e encontrados = importados + ignorados', async () => {
    ig.nativePosts.set(igAccount, [native(10 * DAY), native(11 * DAY), native(12 * DAY)]);
    const first = await startedImport();
    let second: HistoryImportView | undefined;
    const list = ig.listNativePosts.bind(ig);
    const spy = vi.spyOn(ig, 'listNativePosts').mockImplementationOnce(async (credentials, options) => {
      const page = await list(credentials, options);
      // Enquanto a página da primeira roda: cancelar e começar outra, que já está rodando.
      expect((await cancelImport(first.id)).status).toBe(204);
      second = await startedImport();
      await db.historyImport.update({
        where: { id: second.id },
        data: { status: 'RUNNING', startedAt: new Date() },
      });
      return page;
    });
    expect(await step(first.id)).toBe('SKIPPED');
    spy.mockRestore();
    expect(await importRow(first.id)).toMatchObject({ status: 'CANCELED', postsImported: 0 });
    expect(await nativeTargets(igAccount)).toHaveLength(0);

    await drive(second!.id);
    const row = await importRow(second!.id);
    expect(row).toMatchObject({ status: 'DONE', postsFound: 3, postsImported: 3, postsSkipped: 0 });
    expect(row.postsFound).toBe(row.postsImported + row.postsSkipped);
  });

  it('[HIS-NF2] página repetida depois de uma falha no meio não conta como ignorado o que ela mesma criou', async () => {
    ig.nativePosts.set(igAccount, [native(10 * DAY), native(11 * DAY), native(12 * DAY)]);
    // Falha temporária nas métricas do 2º post: a página volta com o 1º já gravado.
    ig.willPost({ type: 'ok' }, { type: 'temporary' });
    const view = await startedImport();
    expect(await step(view.id)).toBe('RETRY');
    expect(await importRow(view.id)).toMatchObject({ postsImported: 1, attempts: 1, status: 'RUNNING' });
    const delayed = await queue.getJobs(['delayed']);
    expect(delayed.map((j) => j.name)).toEqual([HISTORY_PAGE_JOB]);
    expect(await drive(view.id)).toEqual(['PAGE', 'DONE']);
    expect(await importRow(view.id)).toMatchObject({
      postsFound: 3,
      postsImported: 3,
      postsSkipped: 0,
      attempts: 0,
    });
  });
});

describe('[HIS-01.5] erros da rede', () => {
  it('[HIS-01.5] sem permissão para listar → PARTIAL com o motivo em pt-BR', async () => {
    ig.willList({ type: 'permission' });
    const view = await startedImport();
    expect(await step(view.id)).toBe('PARTIAL');
    expect(await importRow(view.id)).toMatchObject({
      status: 'PARTIAL',
      failureMessage: HISTORY_IMPORT_FAILURE_MESSAGES.PERMISSION_MISSING,
    });
  });

  it('[HIS-01.5][HIS-03.1] sem permissão de métricas: posts entram, a importação termina PARTIAL', async () => {
    ig.nativePosts.set(igAccount, [native(10 * DAY)]);
    ig.willPost({ type: 'permission' });
    const view = await startedImport();
    expect(await drive(view.id)).toEqual(['PAGE', 'PARTIAL']);
    expect(await importRow(view.id)).toMatchObject({ status: 'PARTIAL', postsImported: 1 });
    expect((await nativeTargets(igAccount))[0]!.metrics).toBeNull();
  });

  it('[HIS-01.5] falha de autenticação → FAILED (reconectar), sem nova tentativa, e a conta vai a NEEDS_REAUTH', async () => {
    ig.willList({ type: 'auth', reason: 'TOKEN_REVOKED' });
    const view = await startedImport();
    expect(await step(view.id)).toBe('FAILED');
    expect(await importRow(view.id)).toMatchObject({
      status: 'FAILED',
      failureMessage: HISTORY_IMPORT_FAILURE_MESSAGES.NEEDS_REAUTH,
    });
    expect((await db.socialAccount.findUniqueOrThrow({ where: { id: igAccount } })).status).toBe(
      'NEEDS_REAUTH',
    );
    expect(await queue.getJobs(['delayed', 'prioritized', 'waiting'])).toHaveLength(1); // só o primeiro, da api
  });

  it('[HIS-01.5] falha temporária: nova tentativa com espera crescente até 5, depois FAILED', async () => {
    ig.willList(...Array.from({ length: 5 }, () => ({ type: 'temporary' as const })));
    const view = await startedImport();
    await queue.obliterate({ force: true });
    const outcomes: string[] = [];
    for (let i = 0; i < 5; i++) outcomes.push(await step(view.id));
    expect(outcomes).toEqual(['RETRY', 'RETRY', 'RETRY', 'RETRY', 'FAILED']);
    const delays = (await queue.getJobs(['delayed'])).map((j) => j.opts.delay).sort((a, b) => a! - b!);
    expect(delays).toEqual([1, 2, 4, 8].map((m) => m * MINUTE));
    expect(await importRow(view.id)).toMatchObject({
      status: 'FAILED',
      failureMessage: HISTORY_IMPORT_FAILURE_MESSAGES.PLATFORM_UNAVAILABLE,
    });
  });

  it('[HIS-01.5] conta desconectada durante a importação → FAILED', async () => {
    const view = await startedImport();
    await db.socialAccount.update({
      where: { id: igAccount },
      data: { status: 'DISCONNECTED', grantId: null },
    });
    expect(await step(view.id)).toBe('FAILED');
    expect(await importRow(view.id)).toMatchObject({
      failureMessage: HISTORY_IMPORT_FAILURE_MESSAGES.ACCOUNT_UNAVAILABLE,
    });
  });
});

describe('[HIS-01.3] importação automática ao conectar', () => {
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

  it('[HIS-01.3][HIS-02.1] a primeira conexão começa 12 meses, autor = quem conectou; reconectar ACTIVE não repete', async () => {
    const accountId = await connectFacebook();
    const rows = await db.historyImport.findMany({ where: { accountId } });
    expect(rows).toEqual([expect.objectContaining({ auto: true, status: 'QUEUED', requestedBy: manager })]);
    const since = rows[0]!.since.toISOString().slice(0, 10);
    const expected = new Date();
    expected.setUTCMonth(expected.getUTCMonth() - 12);
    expect(Math.abs(new Date(since).getTime() - expected.getTime())).toBeLessThan(3 * DAY);
    const jobs = (await queue.getJobs(['prioritized', 'waiting'])).filter(
      (j) => (j.data as { importId?: string }).importId === rows[0]!.id,
    );
    expect(jobs).toHaveLength(1);

    // Reconectar uma conta ACTIVE não é "primeira conexão".
    await api().post(`${base()}/history-imports/${rows[0]!.id}/cancel`).set('Authorization', bearer());
    await connectFacebook();
    expect(await db.historyImport.count({ where: { accountId } })).toBe(1);

    // Desconectada e conectada de novo: importa outra vez.
    const disconnected = await api()
      .post(`${base()}/social-accounts/${accountId}/disconnect`)
      .set('Authorization', bearer());
    expect(disconnected.status).toBe(200);
    expect(await connectFacebook()).toBe(accountId);
    expect(await db.historyImport.count({ where: { accountId, auto: true } })).toBe(2);
  });
});

describe('[HIS-04] detecção diária de novos posts nativos', () => {
  const collectAccount = (accountId: string) =>
    metricsProcessor().process({
      id: randomUUID(),
      name: 'collect-account',
      data: { agencyId: ids.agencyA, locationId: ids.locationA1, accountId },
    } as Job);
  const detectJobs = () =>
    queue
      .getJobs(['waiting', 'prioritized', 'delayed'])
      .then((jobs) => jobs.filter((job) => job.name === HISTORY_DETECT_JOB));
  const seenAt = async () =>
    (await db.metricSync.findUniqueOrThrow({ where: { accountId: igAccount } })).nativeSeenAt;
  /** Uma "manhã": a coleta diária devida e a detecção que ela enfileira, até o fim da rodada. */
  async function morning() {
    await db.metricSync.update({
      where: { accountId: igAccount },
      data: { nextRunAt: new Date(Date.now() - MINUTE) },
    });
    expect(await collectAccount(igAccount)).toBe('COLLECTED');
    return runQueued();
  }
  async function imported(posts: NativePost[]) {
    ig.nativePosts.set(igAccount, posts);
    const view = await startedImport();
    await drive(view.id);
    expect(await importRow(view.id)).toMatchObject({ status: 'DONE' });
    await queue.obliterate({ force: true });
    ig.listCalls.length = 0;
  }

  it('[HIS-04.2] sem importação concluída, a coleta diária não procura posts nativos', async () => {
    ig.nativePosts.set(igAccount, [native(HOUR)]);
    expect(await collectAccount(igAccount)).toBe('COLLECTED');
    expect(await detectJobs()).toHaveLength(0);
    expect(ig.listCalls).toEqual([]);
    expect(await nativeTargets(igAccount)).toHaveLength(0);
  });

  it('[HIS-04.1][HIS-05.5] a coleta diária só enfileira a detecção na fila history, sem chamar a rede', async () => {
    const old = native(30 * DAY);
    await imported([old]);
    ig.nativePosts.set(igAccount, [old, native(HOUR)]);
    await db.metricSync.update({
      where: { accountId: igAccount },
      data: { nextRunAt: new Date(Date.now() - MINUTE) },
    });
    expect(await collectAccount(igAccount)).toBe('COLLECTED');
    expect(ig.listCalls).toEqual([]);
    const jobs = await detectJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.data).toEqual({
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      accountId: igAccount,
      since: old.publishedAt.toISOString(),
      cursor: null,
      imported: 0,
      latest: null,
    });
    expect(await metricsQueue.getJobs(['waiting', 'prioritized', 'delayed'])).toHaveLength(0);
  });

  it('[HIS-04.1][HIS-04.3] depois de uma importação, traz até 50 novos por dia, a partir do mais recente conhecido, em páginas de 5', async () => {
    const old = native(30 * DAY);
    await imported([old]);

    // 60 novos (um deles publicado pelo próprio CRM) desde o último conhecido.
    const fresh = Array.from({ length: 60 }, (_, i) => native((i + 1) * HOUR));
    await seedSystemPublished(igAccount, fresh[0]!.externalId, fresh[0]!.publishedAt);
    ig.nativePosts.set(igAccount, [old, ...fresh]);

    await morning();
    expect(ig.listCalls[0]).toEqual(
      expect.objectContaining({ accountId: igAccount, since: old.publishedAt, cursor: null, limit: 5 }),
    );
    expect(ig.listCalls.every((c) => c.limit === HISTORY_PAGE_SIZE)).toBe(true);
    const targets = await nativeTargets(igAccount);
    // 1 da importação + 50 novos (o mais recente já era do sistema).
    expect(targets).toHaveLength(51);
    expect(targets.every((t) => t.post.createdBy === manager)).toBe(true);
    expect(
      await db.postTarget.count({ where: { accountId: igAccount, externalId: fresh[0]!.externalId } }),
    ).toBe(1);
    // Ficaram posts novos para amanhã: o mais recente conhecido não avança.
    expect(await seenAt()).toEqual(old.publishedAt);
    // Post de 1 h: segue a escada a partir do T+24h.
    const recent = targets.find((t) => t.externalId === fresh[1]!.externalId)!;
    expect(recent.metrics).toMatchObject({ stage: 'IMPORT', done: false });
  });

  it('[HIS-04.1] 70 posts novos entram em dois dias, sem perder nenhum, e só então o mais recente conhecido avança', async () => {
    const old = native(30 * DAY);
    await imported([old]);
    const fresh = Array.from({ length: 70 }, (_, i) => native((i + 1) * HOUR));
    ig.nativePosts.set(igAccount, [old, ...fresh]);

    await morning();
    expect(await nativeTargets(igAccount)).toHaveLength(51);
    expect(await seenAt()).toEqual(old.publishedAt);

    await morning();
    const targets = await nativeTargets(igAccount);
    expect(targets).toHaveLength(71);
    expect(new Set(targets.map((t) => t.externalId))).toEqual(
      new Set([old, ...fresh].map((p) => p.externalId)),
    );
    expect(await seenAt()).toEqual(fresh[0]!.publishedAt);

    // Terceiro dia, nada novo: só o mais recente conhecido é listado (e pulado).
    ig.listCalls.length = 0;
    await morning();
    expect(ig.listCalls).toHaveLength(1);
    expect(await nativeTargets(igAccount)).toHaveLength(71);
  });

  it('[HIS-04.1] native_seen_at nunca recua e nasce sem corrida quando a conta não tem sincronização', async () => {
    const future = new Date(Date.now() + DAY);
    await db.metricSync.create({
      data: { accountId: igAccount, locationId: ids.locationA1, nextRunAt: future, nativeSeenAt: future },
    });
    ig.nativePosts.set(igAccount, [native(10 * DAY)]);
    await drive((await startedImport()).id);
    expect(await seenAt()).toEqual(future);

    // Conta sem linha em metric_syncs: a página cria a linha com o mais recente.
    const other = await newAccount('INSTAGRAM');
    const post = native(5 * DAY);
    ig.nativePosts.set(other, [post]);
    await drive((await startedImport(other)).id);
    expect((await db.metricSync.findUniqueOrThrow({ where: { accountId: other } })).nativeSeenAt).toEqual(
      post.publishedAt,
    );
  });

  it('[HIS-04.2] com importação em andamento, a detecção espera', async () => {
    await imported([native(30 * DAY)]);
    await startedImport();
    await queue.obliterate({ force: true });
    await db.metricSync.update({
      where: { accountId: igAccount },
      data: { nextRunAt: new Date(Date.now() - MINUTE) },
    });
    expect(await collectAccount(igAccount)).toBe('COLLECTED');
    expect(await detectJobs()).toHaveLength(0);
    expect(ig.listCalls).toEqual([]);
  });
});

describe('[HIS-05] acesso, isolamento e limites', () => {
  it('[HIS-05.2] conta e importação de outra sub-conta pela URL da A1 → 404, sem tocar nelas', async () => {
    const a2Account = await newAccount('INSTAGRAM', ids.locationA2);
    const a2Import = await db.historyImport.create({
      data: {
        locationId: ids.locationA2,
        accountId: a2Account,
        since: new Date('2026-01-01T00:00:00.000Z'),
        requestedBy: owner,
      },
    });
    const start = await startImport(a2Account);
    expect(start.status).toBe(404);
    expect(start.body.error.code).toBe('SOCIAL_ACCOUNT_NOT_FOUND');
    const cancel = await cancelImport(a2Import.id);
    expect(cancel.status).toBe(404);
    expect(cancel.body.error.code).toBe('HISTORY_IMPORT_NOT_FOUND');
    expect((await importRow(a2Import.id)).status).toBe('QUEUED');
    const list = await listImports();
    expect(list.body.items).toEqual([]);
    expect(await db.historyImport.count({ where: { accountId: a2Account } })).toBe(1);
  });

  it('[HIS-05.3] job de outra sub-conta não enxerga a importação (RLS)', async () => {
    const view = await startedImport();
    expect(await step(view.id, ids.locationA2)).toBe('SKIPPED');
    expect((await importRow(view.id)).status).toBe('QUEUED');
  });

  it('[HIS-05.4] history_import: a 11ª escrita na hora → 429 RATE_LIMITED com Retry-After', async () => {
    for (let i = 0; i < 10; i++) {
      const res = await startImport(randomUUID());
      expect(res.status, `chamada ${i + 1}`).toBe(404);
    }
    const limited = await startImport(randomUUID());
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('[HIS-01.6][HIS-05.4] cancelar não gasta nem depende do limite de iniciar: depois de 10 importações ainda dá para cancelar', async () => {
    const view = await startedImport();
    for (let i = 0; i < 9; i++) expect((await startImport(randomUUID())).status).toBe(404);
    expect((await startImport(randomUUID())).status).toBe(429);
    const res = await cancelImport(view.id);
    expect(res.status).toBe(204);
    expect((await importRow(view.id)).status).toBe('CANCELED');
  });
});
