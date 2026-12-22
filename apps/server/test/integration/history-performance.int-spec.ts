/**
 * Desempenho do histórico das redes (spec 15, tarefa 7) com Postgres, RLS e Redis reais e o adapter
 * de métricas falso: HIS-NF1 (1.000 posts em 24 meses: chamadas e jobs proporcionais às páginas,
 * na fila própria `history`, fora da coleta e das filas de publicação) e HIS-NF3 (calendário do mês com
 * 2.000 posts nativos abaixo de 300 ms no p95). O consumidor da fila fica fechado: os passos rodam
 * pelo `HistoryRunner`, na ordem do teste, e o tempo medido é o do trabalho do worker (sem a espera
 * do limitador de saída, que com a rede real é o que dita os 60 min).
 */
import { randomUUID } from 'node:crypto';
import type { HistoryImportView } from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Queue } from 'bullmq';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createWorker } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { FakeInsights } from '../../src/integrations/social/insights/fake.insights';
import { InsightsRegistry } from '../../src/integrations/social/insights/insights-registry';
import type { NativePost } from '../../src/integrations/social/insights/social-insights';
import { HISTORY_QUEUE, HistoryQueue } from '../../src/modules/history/history-queue';
import { HISTORY_PAGE_SIZE, HistoryRunner } from '../../src/modules/history/history-runner.service';
import { HISTORY_DAYS_WINDOWS } from '../../src/modules/history/history-store';
import { HistoryProcessor } from '../../src/modules/history/history.processor';
import { METRICS_QUEUE } from '../../src/modules/metrics/metrics-queue';
import { MetricsProcessor } from '../../src/modules/metrics/metrics.processor';
import { CalendarService } from '../../src/modules/posts/calendar.service';
import { PUBLISH_QUEUES } from '../../src/modules/posts/publish-queue';
import { LOCK_KEY } from '../../src/modules/scheduling/scheduler-keys';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET, TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

const DAY = 24 * 60 * 60 * 1000;
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });

let app: INestApplication;
let worker: INestApplicationContext;
let redis: Redis;
let db: PrismaClient;
let queue: Queue;
let ids: TenantFixture;
let manager: string;

const bearer = () =>
  `Bearer ${new JwtService().sign(
    { sub: manager, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  )}`;

async function newInstagram(): Promise<string> {
  const grant = await db.socialGrant.create({
    data: {
      locationId: ids.locationA1,
      authProvider: 'META_FACEBOOK',
      externalUserId: `pessoa-${randomUUID()}`,
      status: 'ACTIVE',
      accessTokenEnc: cipher.encrypt('token-secreto-do-grant'),
      scopes: ['escopo'],
      createdByUserId: manager,
    },
  });
  const row = await db.socialAccount.create({
    data: {
      locationId: ids.locationA1,
      grantId: grant.id,
      platform: 'INSTAGRAM',
      authProvider: 'META_FACEBOOK',
      type: 'INSTAGRAM_BUSINESS',
      externalId: `conta-${randomUUID()}`,
      name: 'Instagram da clínica',
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
      connectedByUserId: manager,
    },
  });
  return row.id;
}

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  Object.assign(process.env, testEnv());
  // Sem varredura do scheduler de outro arquivo no meio da medição.
  await redis.set(LOCK_KEY, 'outra-instancia', 'PX', 30 * 60_000);
  worker = await createWorker();
  // Os passos rodam pelo runner, na ordem do teste: o consumidor fica fechado.
  await worker.get(MetricsProcessor).worker.close();
  await worker.get(HistoryProcessor).worker.close();
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
  queue = worker.get<Queue>(getQueueToken(HISTORY_QUEUE));
  await queue.obliterate({ force: true });
  ids = await seedTenants(db);
  manager = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  await db.locationUser.updateMany({ where: { userId: manager }, data: { role: 'MANAGER' } });
});

afterAll(async () => {
  await db.historyImport.updateMany({
    where: { status: { in: ['QUEUED', 'RUNNING'] } },
    data: { status: 'CANCELED', finishedAt: new Date() },
  });
  await queue.obliterate({ force: true });
  await app.close();
  await worker.close();
  await redis.del(LOCK_KEY);
  redis.disconnect();
  await db.$disconnect();
});

describe('[HIS-NF1] importação de 1.000 posts em 24 meses', () => {
  it('[HIS-NF1] termina com chamadas e jobs proporcionais às páginas, abaixo da coleta e fora da publicação', async () => {
    const accountId = await newInstagram();
    const ig = worker.get(InsightsRegistry).get('INSTAGRAM') as FakeInsights;
    ig.reset();
    const now = Date.now();
    // 1.000 posts espalhados pelos 24 meses (o mais velho com 720 dias), sem capa.
    const posts: NativePost[] = Array.from({ length: 1_000 }, (_, i) => ({
      externalId: `nf1-${i}`,
      publishedAt: new Date(now - (1 + Math.floor((i * 719) / 1_000)) * DAY - i * 1_000),
      caption: `Post antigo ${i}`,
      format: i % 3 === 0 ? 'REEL' : 'PHOTO',
      permalink: `https://www.instagram.com/p/nf1-${i}/`,
      coverUrl: null,
      metrics: null,
    }));
    ig.nativePosts.set(accountId, posts);
    const enqueue = vi.spyOn(worker.get(HistoryQueue), 'enqueue');

    const res = await request(app.getHttpServer())
      .post(`/api/v1/locations/${ids.locationA1}/social-accounts/${accountId}/history-imports`)
      .set('Authorization', bearer())
      .send({ months: 24 });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const view = res.body as HistoryImportView;

    // Fila própria (HIS-05.5, O1): a importação nunca disputa a fila de publicação nem a da coleta.
    const historyQueueName = (worker.get(HistoryQueue) as unknown as { queue: Queue }).queue.name;
    expect(historyQueueName).toBe(HISTORY_QUEUE);
    expect(PUBLISH_QUEUES as readonly string[]).not.toContain(historyQueueName);
    expect(historyQueueName).not.toBe(METRICS_QUEUE);
    const first = await queue.getJobs(['prioritized', 'waiting']);
    expect(first).toHaveLength(1);

    const runner = worker.get(HistoryRunner);
    const job = { agencyId: ids.agencyA, locationId: ids.locationA1, importId: view.id };
    const outcomes: string[] = [];
    const startedAt = performance.now();
    for (let i = 0; i < 1_000; i++) {
      const outcome = await runInTenant({ agencyId: ids.agencyA, locationId: ids.locationA1 }, () =>
        runner.step(job),
      );
      outcomes.push(outcome);
      if (outcome !== 'PAGE' && outcome !== 'DAYS') break;
    }
    const seconds = (performance.now() - startedAt) / 1000;

    const pages = Math.ceil(posts.length / HISTORY_PAGE_SIZE);
    const row = await db.historyImport.findUniqueOrThrow({ where: { id: view.id } });
    expect(row).toMatchObject({ status: 'DONE', postsFound: 1_000, postsImported: 1_000, postsSkipped: 0 });
    expect(outcomes.at(-1)).toBe('DONE');
    // Uma chamada de lista por página, uma de métricas por post, uma por janela do histórico diário.
    expect(ig.listCalls).toHaveLength(pages);
    expect(ig.postCalls).toHaveLength(1_000);
    expect(ig.historyCalls).toHaveLength(HISTORY_DAYS_WINDOWS);
    // Um job por passo: as páginas (a primeira veio da api) e as janelas do histórico diário.
    expect(enqueue).toHaveBeenCalledTimes(pages - 1 + HISTORY_DAYS_WINDOWS);
    expect(await db.postTarget.count({ where: { accountId, post: { native: true } } })).toBe(1_000);

    const jobs = pages + HISTORY_DAYS_WINDOWS;
    const perJob = (posts.length + pages + HISTORY_DAYS_WINDOWS) / jobs;
    console.info(
      `[HIS-NF1] 1.000 posts em 24 meses: ${seconds.toFixed(1)} s de trabalho do worker, ` +
        `${jobs} jobs, ${ig.listCalls.length} listas + ${ig.postCalls.length} métricas + ` +
        `${ig.historyCalls.length} janelas do histórico ` +
        `(${perJob.toFixed(1)} chamadas à rede por job, em média)`,
    );
    // Sem a espera da rede, o trabalho do próprio worker fica muito abaixo dos 60 min.
    expect(seconds).toBeLessThan(10 * 60);
  }, 900_000);
});

describe('[HIS-NF3] calendário com posts nativos', () => {
  it('[HIS-NF3] o mês com 2.000 posts nativos responde em ≤ 300 ms (p95 de 20 execuções)', async () => {
    const accountId = await newInstagram();
    const base = Date.parse('2026-10-01T12:00:00Z');
    const postIds = Array.from({ length: 2_000 }, () => randomUUID());
    await db.post.createMany({
      data: postIds.map((id, i) => ({
        id,
        locationId: ids.locationA1,
        caption: `Nativo ${i}`,
        searchText: `nativo ${i}`,
        createdBy: manager,
        native: true,
      })),
    });
    // O gatilho deriva `status = PUBLISHED` e `scheduled_at` dos destinos publicados.
    await db.postTarget.createMany({
      data: postIds.map((postId, i) => {
        const at = new Date(base + (i % 31) * DAY + Math.floor(i / 31) * 7 * 60_000);
        return {
          postId,
          locationId: ids.locationA1,
          accountId,
          platform: 'INSTAGRAM' as const,
          format: 'PHOTO' as const,
          status: 'PUBLISHED' as const,
          runAt: at,
          publishedAt: at,
          externalId: `nf3-${i}`,
          permalink: `https://www.instagram.com/p/nf3-${i}/`,
        };
      }),
    });
    const service = app.get(CalendarService);
    const tenant = { agencyId: ids.agencyA, locationId: ids.locationA1, userId: manager };
    const query = { from: '2026-10-01', to: '2026-11-11' };
    await runInTenant(tenant, () => service.query(ids.locationA1, query));

    const durations: number[] = [];
    for (let i = 0; i < 20; i++) {
      const startedAt = performance.now();
      const body = await runInTenant(tenant, () => service.query(ids.locationA1, query));
      durations.push(performance.now() - startedAt);
      expect(body.items).toHaveLength(2_000);
      expect(body.items.every((item) => item.native === true)).toBe(true);
    }
    durations.sort((a, b) => a - b);
    const p95 = durations[Math.ceil(0.95 * durations.length) - 1]!;
    console.info(`[HIS-NF3] calendário com 2.000 posts nativos: p95 ${p95.toFixed(0)} ms`);
    expect(p95).toBeLessThanOrEqual(300);
  }, 120_000);
});
