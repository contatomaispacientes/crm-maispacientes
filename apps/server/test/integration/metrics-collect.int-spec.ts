/**
 * Coleta de métricas no worker (spec 04, tarefa 4), com Postgres, RLS e Redis reais e o adapter de
 * métricas falso: marcos do post, snapshot e último valor, novas tentativas com espera, reconexão,
 * falta de permissão, post sumido, coleta diária da conta, deduplicação por `jobId` e tenant do job.
 */
import { randomUUID } from 'node:crypto';
import { localDate, type MetricStage } from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplicationContext } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createWorker } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { FakeInsights } from '../../src/integrations/social/insights/fake.insights';
import { InsightsRegistry } from '../../src/integrations/social/insights/insights-registry';
import { lastCompleteMetaDays, metaDate } from '../../src/integrations/social/insights/social-insights';
import { MetricsCollectService, nextAccountRunAt } from '../../src/modules/metrics/collect.service';
import {
  collectAccountJobId,
  collectPostJobId,
  COLLECT_ACCOUNT_JOB,
  COLLECT_POST_JOB,
  METRICS_JOB_OPTIONS,
  METRICS_QUEUE,
  type MetricsJob,
} from '../../src/modules/metrics/metrics-queue';
import { enqueueForTenant } from '../../src/common/tenant/tenant-jobs';
import { MetricsProcessor } from '../../src/modules/metrics/metrics.processor';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const TOKEN = 'token-secreto-do-grant';
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });

let db: PrismaClient;
let worker: INestApplicationContext;
let queue: Queue<MetricsJob>;
let ig: FakeInsights;
let fb: FakeInsights;
let ids: TenantFixture;
let userId: string;
let igAccount: string;
let fbAccount: string;

const ago = (ms: number) => new Date(Date.now() - ms);
const metric = (targetId: string) => db.postMetric.findUnique({ where: { targetId } });
const snapshots = (targetId: string) =>
  db.postMetricSnapshot.findMany({ where: { targetId }, orderBy: { collectedAt: 'asc' } });
const sync = (accountId: string) => db.metricSync.findUnique({ where: { accountId } });
const account = (id: string) => db.socialAccount.findUniqueOrThrow({ where: { id } });

const postJob = (targetId: string, stage: MetricStage, locationId = ids.locationA1) =>
  ({
    id: randomUUID(),
    name: 'collect-post',
    data: { agencyId: ids.agencyA, locationId, targetId, stage },
  }) as Job<MetricsJob>;
const accountJob = (accountId: string) =>
  ({
    id: randomUUID(),
    name: 'collect-account',
    data: { agencyId: ids.agencyA, locationId: ids.locationA1, accountId },
  }) as Job<MetricsJob>;

/** Enfileira como o `metrics-sweep` (tarefa 5): tenant obrigatório, opções e `jobId` do contrato. */
const enqueue = (name: string, data: MetricsJob, jobId: string) =>
  enqueueForTenant(
    {
      add: (jobName: string, payload: MetricsJob) =>
        queue.add(jobName, payload, { ...METRICS_JOB_OPTIONS, jobId }),
    },
    name,
    data,
  );

const processor = () => worker.get(MetricsProcessor);
const collectPost = (targetId: string, stage: MetricStage) => processor().process(postJob(targetId, stage));
const collectAccount = (accountId: string) => processor().process(accountJob(accountId));

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean, timeoutMs = 10_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (ok(value) || Date.now() > until) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function newAccount(platform: 'FACEBOOK' | 'INSTAGRAM') {
  const grant = await db.socialGrant.create({
    data: {
      locationId: ids.locationA1,
      authProvider: 'META_FACEBOOK',
      externalUserId: `pessoa-${randomUUID()}`,
      status: 'ACTIVE',
      accessTokenEnc: cipher.encrypt(TOKEN),
      scopes: ['instagram_manage_insights', 'read_insights'],
      createdByUserId: userId,
    },
  });
  const row = await db.socialAccount.create({
    data: {
      locationId: ids.locationA1,
      grantId: grant.id,
      platform,
      authProvider: 'META_FACEBOOK',
      type: platform === 'FACEBOOK' ? 'FACEBOOK_PAGE' : 'INSTAGRAM_BUSINESS',
      externalId: `conta-${randomUUID()}`,
      name: 'Conta da clínica',
      accessTokenEnc: platform === 'FACEBOOK' ? cipher.encrypt('token-da-pagina') : null,
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return row.id;
}

/** Destino publicado pelo sistema há `age` ms. */
async function seedPublished(
  opts: { platform?: 'INSTAGRAM' | 'FACEBOOK'; age?: number; deleted?: boolean } = {},
) {
  const platform = opts.platform ?? 'INSTAGRAM';
  const post = await db.post.create({
    data: {
      locationId: ids.locationA1,
      caption: 'Legenda',
      createdBy: userId,
      deletedAt: opts.deleted ? new Date() : null,
    },
  });
  return db.postTarget.create({
    data: {
      postId: post.id,
      locationId: ids.locationA1,
      accountId: platform === 'INSTAGRAM' ? igAccount : fbAccount,
      platform,
      format: platform === 'INSTAGRAM' ? 'PHOTO' : 'TEXT',
      status: 'PUBLISHED',
      attempt: 1,
      runAt: ago((opts.age ?? 2 * HOUR) + MINUTE),
      publishedAt: ago(opts.age ?? 2 * HOUR),
      externalId: `midia-${randomUUID()}`,
    },
  });
}

beforeAll(async () => {
  db = superClient();
  Object.assign(process.env, testEnv());
  worker = await createWorker();
  queue = worker.get<Queue<MetricsJob>>(getQueueToken(METRICS_QUEUE));
});

beforeEach(async () => {
  await queue.obliterate({ force: true });
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  igAccount = await newAccount('INSTAGRAM');
  fbAccount = await newAccount('FACEBOOK');
  ig = worker.get(InsightsRegistry).get('INSTAGRAM') as FakeInsights;
  fb = worker.get(InsightsRegistry).get('FACEBOOK') as FakeInsights;
  ig.reset();
  fb.reset();
});

afterAll(async () => {
  await worker.close();
  await db.$disconnect();
});

describe('[MET-01] coleta das métricas do post', () => {
  it('[MET-01.1][MET-01.2] o marco T+1h grava o snapshot, o último valor e o frescor da conta', async () => {
    const row = await seedPublished();
    ig.postValues.set(row.externalId!, {
      views: 1200,
      reach: 900,
      likes: 40,
      comments: 5,
      shares: 3,
      saves: 7,
    });
    expect(await collectPost(row.id, 'T1H')).toBe('COLLECTED');

    expect(ig.postCalls).toEqual([
      { accountId: igAccount, externalPostId: row.externalId, format: 'PHOTO', privateVideo: false },
    ]);
    const snaps = await snapshots(row.id);
    expect(snaps).toHaveLength(1);
    expect(snaps[0]).toMatchObject({ stage: 'T1H', views: 1200, reach: 900, saves: 7 });
    const last = await metric(row.id);
    expect(last).toMatchObject({
      locationId: ids.locationA1,
      stage: 'T1H',
      views: 1200,
      reach: 900,
      likes: 40,
      comments: 5,
      shares: 3,
      saves: 7,
      failures: 0,
      nextAttemptAt: null,
      lastError: null,
      done: false,
    });
    expect(last!.collectedAt).toEqual(snaps[0]!.collectedAt);
    expect((await sync(igAccount))?.lastSuccessAt).toEqual(snaps[0]!.collectedAt);
  });

  it('[MET-01.2] métrica que a rede não oferece fica nula (saves no Facebook)', async () => {
    const row = await seedPublished({ platform: 'FACEBOOK' });
    expect(await collectPost(row.id, 'T1H')).toBe('COLLECTED');
    expect(await metric(row.id)).toMatchObject({ views: 100, reach: 80, saves: null });
  });

  it('[MET-01.1] antes de 1 h não coleta; T+24h atualiza o último valor e guarda os dois snapshots', async () => {
    const early = await seedPublished({ age: 59 * MINUTE });
    expect(await collectPost(early.id, 'T1H')).toBe('SKIPPED');
    expect(ig.postCalls).toHaveLength(0);
    expect(await metric(early.id)).toBeNull();

    const row = await seedPublished({ age: 25 * HOUR });
    await db.postMetric.create({
      data: { targetId: row.id, locationId: ids.locationA1, stage: 'T1H', reach: 10, collectedAt: ago(DAY) },
    });
    ig.defaultPost = { views: 500, reach: 300, likes: 20, comments: 1, shares: 0, saves: 2 };
    expect(await collectPost(row.id, 'T24H')).toBe('COLLECTED');
    expect(await metric(row.id)).toMatchObject({ stage: 'T24H', reach: 300, done: false });
  });

  it('[MET-01.1] o marco T+7d congela o destino (done)', async () => {
    const row = await seedPublished({ age: 7 * DAY + HOUR });
    expect(await collectPost(row.id, 'T7D')).toBe('COLLECTED');
    expect(await metric(row.id)).toMatchObject({ stage: 'T7D', done: true });
    expect(await collectPost(row.id, 'T7D')).toBe('SKIPPED');
    expect(ig.postCalls).toHaveLength(1);
  });

  it('[MET-01.3] com marcos vencidos, coleta só o mais recente; o job de um marco superado é ignorado', async () => {
    const row = await seedPublished({ age: 30 * HOUR });
    expect(await collectPost(row.id, 'T1H')).toBe('SKIPPED');
    expect(await collectPost(row.id, 'T24H')).toBe('COLLECTED');
    expect((await snapshots(row.id)).map((s) => s.stage)).toEqual(['T24H']);

    // Mais de 8 dias: nada.
    const old = await seedPublished({ age: 8 * DAY + HOUR });
    expect(await collectPost(old.id, 'T7D')).toBe('SKIPPED');
    expect(ig.postCalls).toHaveLength(1);
  });

  it('[MET-01.1] idempotente: o mesmo jobId enfileirado duas vezes coleta uma vez', async () => {
    const row = await seedPublished();
    const job = {
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      targetId: row.id,
      stage: 'T1H' as const,
    };
    await enqueue(COLLECT_POST_JOB, job, collectPostJobId(row.id, 'T1H', null));
    await enqueue(COLLECT_POST_JOB, job, collectPostJobId(row.id, 'T1H', null));
    await waitFor(
      () => metric(row.id),
      (m) => m?.stage === 'T1H',
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(ig.postCalls).toHaveLength(1);
    expect(await queue.getJob(collectPostJobId(row.id, 'T1H', null))).toBeTruthy();
    // E o mesmo job processado de novo (Redis perdido) não consulta a rede outra vez.
    expect(await collectPost(row.id, 'T1H')).toBe('SKIPPED');
    expect(ig.postCalls).toHaveLength(1);
  });

  it('[MET-01.4] erro temporário ou limite: nova tentativa com espera crescente; a 5ª falha encerra o marco', async () => {
    const row = await seedPublished();
    ig.willPost({ type: 'temporary', kind: 'RATE_LIMITED' });
    const before = Date.now();
    expect(await collectPost(row.id, 'T1H')).toBe('RETRY');
    let m = await metric(row.id);
    expect(m).toMatchObject({ failures: 1, lastError: 'RATE_LIMITED', stage: null, done: false });
    expect(m!.nextAttemptAt!.getTime()).toBeGreaterThanOrEqual(before + 15 * MINUTE);
    expect(m!.nextAttemptAt!.getTime()).toBeLessThan(before + 16 * MINUTE);
    expect((await sync(igAccount))?.lastError).toBe('RATE_LIMITED');

    // A falha muda o `next_attempt_at`: o sweep gera um jobId novo para a nova tentativa.
    expect(collectPostJobId(row.id, 'T1H', m!.nextAttemptAt)).not.toBe(collectPostJobId(row.id, 'T1H', null));

    // Ainda esperando: o job não consulta a rede.
    expect(await collectPost(row.id, 'T1H')).toBe('SKIPPED');
    expect(ig.postCalls).toHaveLength(1);

    // Segunda falha: 30 min.
    await db.postMetric.update({ where: { targetId: row.id }, data: { nextAttemptAt: ago(MINUTE) } });
    ig.willPost({ type: 'temporary' });
    expect(await collectPost(row.id, 'T1H')).toBe('RETRY');
    m = await metric(row.id);
    expect(m).toMatchObject({ failures: 2, lastError: 'TEMPORARY' });
    expect(m!.nextAttemptAt!.getTime()).toBeGreaterThanOrEqual(Date.now() + 29 * MINUTE);

    // Quinta falha: o marco fica registrado sem valores novos e o próximo segue.
    await db.postMetric.update({
      where: { targetId: row.id },
      data: { failures: 4, nextAttemptAt: ago(MINUTE) },
    });
    ig.willPost({ type: 'temporary' });
    expect(await collectPost(row.id, 'T1H')).toBe('EXHAUSTED');
    expect(await metric(row.id)).toMatchObject({
      stage: 'T1H',
      failures: 0,
      nextAttemptAt: null,
      lastError: 'TEMPORARY',
      collectedAt: null,
      views: null,
      done: false,
    });
    expect(await snapshots(row.id)).toHaveLength(0);
  });

  it('[MET-01.5] token recusado: a conta vai para NEEDS_REAUTH e não coleta até voltar a ACTIVE', async () => {
    const row = await seedPublished();
    ig.willPost({ type: 'auth', reason: 'TOKEN_REVOKED' });
    expect(await collectPost(row.id, 'T1H')).toBe('NEEDS_REAUTH');
    expect(await account(igAccount)).toMatchObject({ status: 'NEEDS_REAUTH', statusReason: 'TOKEN_REVOKED' });
    expect((await sync(igAccount))?.lastError).toBe('AUTH');

    expect(await collectPost(row.id, 'T1H')).toBe('ACCOUNT_NOT_USABLE');
    expect(ig.postCalls).toHaveLength(1);
    // Sem valores, mas com `next_attempt_at` novo: na volta a ACTIVE o sweep gera outro jobId.
    expect(await metric(row.id)).toMatchObject({ stage: null, collectedAt: null, lastError: 'AUTH' });
    expect((await metric(row.id))!.nextAttemptAt).toBeInstanceOf(Date);
  });

  it('[MET-01.6] sem permissão de métricas: registra PERMISSION_MISSING e a conta segue ACTIVE', async () => {
    const row = await seedPublished();
    ig.willPost({ type: 'permission' });
    expect(await collectPost(row.id, 'T1H')).toBe('PERMISSION_MISSING');
    expect((await account(igAccount)).status).toBe('ACTIVE');
    const s = await sync(igAccount);
    expect(s).toMatchObject({ lastError: 'PERMISSION_MISSING', lastSuccessAt: null });
    expect(s!.lastErrorAt).toBeInstanceOf(Date);
    expect(await metric(row.id)).toMatchObject({ lastError: 'PERMISSION_MISSING', failures: 1 });

    // A coleta seguinte que dá certo limpa o alerta.
    await db.postMetric.update({ where: { targetId: row.id }, data: { nextAttemptAt: ago(MINUTE) } });
    expect(await collectPost(row.id, 'T1H')).toBe('COLLECTED');
    expect(await sync(igAccount)).toMatchObject({ lastError: null, lastErrorAt: null });
  });

  it('[MET-01.7] post sumido na rede: para de coletar e mantém o último valor', async () => {
    const row = await seedPublished({ age: 25 * HOUR });
    await db.postMetric.create({
      data: { targetId: row.id, locationId: ids.locationA1, stage: 'T1H', reach: 42, collectedAt: ago(DAY) },
    });
    ig.willPost({ type: 'gone' });
    expect(await collectPost(row.id, 'T24H')).toBe('GONE');
    expect(await metric(row.id)).toMatchObject({ done: true, stage: 'T1H', reach: 42 });
    expect(await collectPost(row.id, 'T24H')).toBe('SKIPPED');
    expect(ig.postCalls).toHaveLength(1);
  });

  it('[MET-01.8] destino de post apagado no sistema não é coletado e sai do sweep', async () => {
    const row = await seedPublished({ deleted: true });
    expect(await collectPost(row.id, 'T1H')).toBe('SKIPPED');
    expect(ig.postCalls).toHaveLength(0);
    expect(await metric(row.id)).toMatchObject({ done: true, stage: null, collectedAt: null });
  });
});

describe('[MET-02] coleta diária da conta', () => {
  it('[MET-02.1][MET-02.2] grava seguidores no dia local e alcance/visualizações dos dois dias da Meta, sem duplicar', async () => {
    const before = new Date();
    ig.followers.set(igAccount, 1500);
    ig.dayValues = { reach: 700, views: 1100 };
    expect(await collectAccount(igAccount)).toBe('COLLECTED');

    expect(ig.accountCalls).toHaveLength(1);
    const { since, until } = lastCompleteMetaDays(before, 2);
    expect(ig.accountCalls[0]).toMatchObject({ accountId: igAccount, since, until });

    const today = localDate(before, 'America/Sao_Paulo');
    const metaDays = [metaDate(since), metaDate(new Date(until.getTime() - 1))];
    const rows = await db.accountMetricsDaily.findMany({ where: { accountId: igAccount } });
    const byDate = new Map(rows.map((r) => [r.date.toISOString().slice(0, 10), r]));
    expect(byDate.get(today)?.followers).toBe(1500);
    for (const date of metaDays) expect(byDate.get(date)).toMatchObject({ reach: 700, views: 1100 });

    const s = await sync(igAccount);
    expect(s).toMatchObject({ failures: 0, lastError: null });
    expect(s!.lastSuccessAt!.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(s!.nextRunAt).toEqual(nextAccountRunAt(s!.lastSuccessAt!, 'America/Sao_Paulo'));

    // Já coletada: o job repetido não consulta a rede.
    expect(await collectAccount(igAccount)).toBe('SKIPPED');
    expect(ig.accountCalls).toHaveLength(1);

    // Nova coleta no mesmo dia substitui os valores, sem linhas novas; seguidores não apagam o alcance.
    await db.metricSync.update({ where: { accountId: igAccount }, data: { nextRunAt: ago(MINUTE) } });
    ig.followers.set(igAccount, 1510);
    ig.dayValues = { reach: 710, views: 1120 };
    expect(await collectAccount(igAccount)).toBe('COLLECTED');
    const again = await db.accountMetricsDaily.findMany({ where: { accountId: igAccount } });
    expect(again).toHaveLength(rows.length);
    const after = new Map(again.map((r) => [r.date.toISOString().slice(0, 10), r]));
    expect(after.get(today)?.followers).toBe(1510);
    for (const date of metaDays) expect(after.get(date)).toMatchObject({ reach: 710, views: 1120 });
  });

  it('[MET-02.1] o próximo horário é 06:00 do dia seguinte no fuso da sub-conta', () => {
    // 10:00 em São Paulo (13:00 UTC) → 06:00 de amanhã (09:00 UTC).
    expect(nextAccountRunAt(new Date('2026-12-14T13:00:00Z'), 'America/Sao_Paulo')).toEqual(
      new Date('2026-12-15T09:00:00Z'),
    );
    // 05:00 em São Paulo → 06:00 do mesmo dia.
    expect(nextAccountRunAt(new Date('2026-12-14T08:00:00Z'), 'America/Sao_Paulo')).toEqual(
      new Date('2026-12-14T09:00:00Z'),
    );
  });

  it('[MET-02.3] erro temporário espera 15 min; permissão registra e reconexão marca NEEDS_REAUTH', async () => {
    ig.willAccount({ type: 'temporary' });
    const before = Date.now();
    expect(await collectAccount(igAccount)).toBe('RETRY');
    let s = await sync(igAccount);
    expect(s).toMatchObject({ failures: 1, lastError: 'TEMPORARY', lastSuccessAt: null });
    expect(s!.nextRunAt.getTime()).toBeGreaterThanOrEqual(before + 15 * MINUTE);

    await db.metricSync.update({
      where: { accountId: igAccount },
      data: { nextRunAt: ago(MINUTE), failures: 4 },
    });
    ig.willAccount({ type: 'temporary', kind: 'RATE_LIMITED' });
    expect(await collectAccount(igAccount)).toBe('EXHAUSTED');
    s = await sync(igAccount);
    expect(s).toMatchObject({ failures: 0, lastError: 'RATE_LIMITED' });
    expect(s!.nextRunAt.getTime()).toBeGreaterThan(Date.now() + HOUR);

    fb.willAccount({ type: 'permission' });
    expect(await collectAccount(fbAccount)).toBe('PERMISSION_MISSING');
    expect((await account(fbAccount)).status).toBe('ACTIVE');
    expect((await sync(fbAccount))?.lastError).toBe('PERMISSION_MISSING');

    await db.metricSync.update({ where: { accountId: igAccount }, data: { nextRunAt: ago(MINUTE) } });
    ig.willAccount({ type: 'auth', reason: 'TOKEN_EXPIRED' });
    expect(await collectAccount(igAccount)).toBe('NEEDS_REAUTH');
    expect((await account(igAccount)).status).toBe('NEEDS_REAUTH');
    expect((await sync(igAccount))?.lastError).toBe('AUTH');
  });

  it('[MET-02.2] idempotente: o mesmo jobId da conta na mesma hora coleta uma vez', async () => {
    const now = new Date();
    const job = { agencyId: ids.agencyA, locationId: ids.locationA1, accountId: fbAccount };
    await enqueue(COLLECT_ACCOUNT_JOB, job, collectAccountJobId(fbAccount, now));
    await enqueue(COLLECT_ACCOUNT_JOB, job, collectAccountJobId(fbAccount, now));
    await waitFor(
      () => sync(fbAccount),
      (s) => s?.lastSuccessAt != null,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(fb.accountCalls).toHaveLength(1);
    expect(await queue.getJob(collectAccountJobId(fbAccount, now))).toBeTruthy();
    expect(collectAccountJobId(fbAccount, new Date('2026-12-14T09:30:00Z'))).toBe(
      `account-metrics-${fbAccount}-2026121409`,
    );
  });
});

describe('[MET-NF3] tenant e payload dos jobs', () => {
  it('[MET-NF3] job com a sub-conta errada não enxerga o destino nem grava nada', async () => {
    const row = await seedPublished();
    // Mesma agência, outra sub-conta; e outra agência.
    expect(await processor().process(postJob(row.id, 'T1H', ids.locationA2))).toBe('SKIPPED');
    const foreign = {
      id: randomUUID(),
      name: 'collect-post',
      data: { agencyId: ids.agencyB, locationId: ids.locationB1, targetId: row.id, stage: 'T1H' },
    } as Job<MetricsJob>;
    expect(await processor().process(foreign)).toBe('SKIPPED');
    const wrongAccount = {
      id: randomUUID(),
      name: 'collect-account',
      data: { agencyId: ids.agencyB, locationId: ids.locationB1, accountId: igAccount },
    } as Job<MetricsJob>;
    expect(await processor().process(wrongAccount)).toBe('SKIPPED');

    expect(ig.postCalls).toHaveLength(0);
    expect(ig.accountCalls).toHaveLength(0);
    expect(await metric(row.id)).toBeNull();
    expect(await sync(igAccount)).toBeNull();
  });

  it('[MET-NF3] payload com campo a mais (um token) ou sem tenant é recusado antes da rede', async () => {
    const row = await seedPublished();
    const withToken = postJob(row.id, 'T1H');
    (withToken.data as unknown as Record<string, unknown>).accessToken = TOKEN;
    await expect(processor().process(withToken)).rejects.toThrow();
    const noTenant = {
      id: 'x',
      name: 'collect-post',
      data: { targetId: row.id, stage: 'T1H' },
    } as unknown as Job<MetricsJob>;
    await expect(processor().process(noTenant)).rejects.toThrow(/tenant/);
    expect(ig.postCalls).toHaveLength(0);
  });

  it('[MET-NF3] o que vai para a fila são só ids, e o token não chega ao Redis', async () => {
    const row = await seedPublished();
    const jobId = collectPostJobId(row.id, 'T1H', null);
    await enqueue(
      COLLECT_POST_JOB,
      { agencyId: ids.agencyA, locationId: ids.locationA1, targetId: row.id, stage: 'T1H' },
      jobId,
    );
    const job = await queue.getJob(jobId);
    expect(Object.keys(job!.data).sort()).toEqual(['agencyId', 'locationId', 'stage', 'targetId']);
    expect(JSON.stringify(job!.data)).not.toContain(TOKEN);
    await expect(
      enqueue(COLLECT_POST_JOB, { locationId: ids.locationA1, targetId: row.id, stage: 'T1H' } as never, 'x'),
    ).rejects.toThrow(/tenant/);
  });

  it('[MET-NF3] a coleta direta no serviço fora do tenant não vê nada', async () => {
    const row = await seedPublished();
    const service = worker.get(MetricsCollectService);
    const outcome = await runInTenant({ agencyId: ids.agencyB, locationId: ids.locationB1 }, () =>
      service.collectPost({
        agencyId: ids.agencyB,
        locationId: ids.locationB1,
        targetId: row.id,
        stage: 'T1H',
      }),
    );
    expect(outcome).toBe('SKIPPED');
    expect(await metric(row.id)).toBeNull();
  });
});

describe('[COL-03] convites de colaboração junto da coleta (spec 16)', () => {
  /** Destino Instagram publicado há 2 h com os colaboradores nas opções. */
  async function seedCollab(collaborators: string[]) {
    const row = await seedPublished();
    return db.postTarget.update({ where: { id: row.id }, data: { options: { collaborators } } });
  }
  const invites = (targetId: string) =>
    db.postCollaborator.findMany({ where: { targetId }, orderBy: { username: 'asc' } });

  it('[COL-03.1][COL-NF1] depois das métricas, uma chamada e upsert por @; quem não veio fica UNKNOWN', async () => {
    const row = await seedCollab(['ana', 'bia', 'carla']);
    ig.collabValues.set(row.externalId!, [
      { username: 'ana', status: 'ACCEPTED' },
      { username: 'bia', status: 'PENDING' },
      // Conta fora da opção: não é gravada.
      { username: 'intrusa', status: 'ACCEPTED' },
    ]);

    expect(await collectPost(row.id, 'T1H')).toBe('COLLECTED');
    expect(ig.collabCalls).toEqual([{ accountId: igAccount, mediaId: row.externalId }]);
    const first = await invites(row.id);
    expect(first.map((i) => [i.username, i.status, i.locationId])).toEqual([
      ['ana', 'ACCEPTED', ids.locationA1],
      ['bia', 'PENDING', ids.locationA1],
      ['carla', 'UNKNOWN', ids.locationA1],
    ]);

    // Próximo marco: atualiza o status e a data da leitura, sem duplicar.
    await db.postTarget.update({ where: { id: row.id }, data: { publishedAt: ago(25 * HOUR) } });
    ig.collabValues.set(row.externalId!, [
      { username: 'ana', status: 'ACCEPTED' },
      { username: 'bia', status: 'DECLINED' },
      { username: 'carla', status: 'ACCEPTED' },
    ]);
    expect(await collectPost(row.id, 'T24H')).toBe('COLLECTED');
    const second = await invites(row.id);
    expect(second.map((i) => [i.username, i.status])).toEqual([
      ['ana', 'ACCEPTED'],
      ['bia', 'DECLINED'],
      ['carla', 'ACCEPTED'],
    ]);
    expect(second[0]!.checkedAt.getTime()).toBeGreaterThanOrEqual(first[0]!.checkedAt.getTime());
    expect(ig.collabCalls).toHaveLength(2);
  });

  it('[COL-NF1] destino sem colaboradores (ou com options antigas) não faz a chamada', async () => {
    const old = await seedPublished();
    const empty = await seedCollab([]);
    const facebook = await seedPublished({ platform: 'FACEBOOK' });
    expect(await collectPost(old.id, 'T1H')).toBe('COLLECTED');
    expect(await collectPost(empty.id, 'T1H')).toBe('COLLECTED');
    expect(await collectPost(facebook.id, 'T1H')).toBe('COLLECTED');
    expect(ig.collabCalls).toEqual([]);
    expect(fb.collabCalls).toEqual([]);
    expect(await db.postCollaborator.count({ where: { locationId: ids.locationA1 } })).toBe(0);
  });

  it('[COL-03.3] falha na leitura: o último status continua e a coleta das métricas segue normal', async () => {
    const row = await seedCollab(['ana']);
    ig.collabValues.set(row.externalId!, [{ username: 'ana', status: 'PENDING' }]);
    expect(await collectPost(row.id, 'T1H')).toBe('COLLECTED');

    await db.postTarget.update({ where: { id: row.id }, data: { publishedAt: ago(25 * HOUR) } });
    ig.willCollab({ type: 'temporary' });
    expect(await collectPost(row.id, 'T24H')).toBe('COLLECTED');

    expect((await invites(row.id)).map((i) => [i.username, i.status])).toEqual([['ana', 'PENDING']]);
    expect(await metric(row.id)).toMatchObject({ stage: 'T24H', failures: 0, lastError: null });
    expect(await sync(igAccount)).toMatchObject({ failures: 0, lastError: null });

    // Erro de acesso na leitura dos convites também não derruba a conta.
    const other = await seedCollab(['bia']);
    ig.willCollab({ type: 'auth', reason: 'TOKEN_REVOKED' });
    expect(await collectPost(other.id, 'T1H')).toBe('COLLECTED');
    expect((await account(igAccount)).status).toBe('ACTIVE');
    expect(await invites(other.id)).toEqual([]);
  });
});
