/**
 * Preparação antecipada e descarte (spec 02, tarefa 8), com Postgres, RLS e Redis reais, o
 * scheduler, o worker consumindo as filas, a api e o publisher falso.
 */
import { randomUUID } from 'node:crypto';
import { POST_FAILURE_MESSAGES, type PostTargetStatus } from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Job, Queue } from 'bullmq';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createScheduler, createWorker } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { FakePublisher } from '../../src/integrations/social/publishers/fake.publisher';
import { PublisherRegistry } from '../../src/integrations/social/publishers/publisher-registry';
import {
  type PostJob,
  type PrepareJob,
  prepareJobId,
  publishQueueName,
} from '../../src/modules/posts/publish-queue';
import { FacebookPublishProcessor } from '../../src/modules/posts/publish.processor';
import { Dispatcher } from '../../src/modules/scheduling/dispatcher';
import { LOCK_KEY } from '../../src/modules/scheduling/scheduler-keys';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET, TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

const MINUTE = 60_000;
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });

let db: PrismaClient;
let redis: Redis;
let scheduler: INestApplicationContext;
let worker: INestApplicationContext;
let api: INestApplication;
let queue: Queue<PostJob>;
let fake: FakePublisher;
let ids: TenantFixture;
let userId: string;
let accountId: string;
let token: string;

const fromNow = (ms: number) => new Date(Date.now() + ms);
const tick = () => scheduler.get(Dispatcher).tick();
const target = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id } });
const stateOf = (enc: string | null) =>
  enc ? (JSON.parse(cipher.decrypt(enc)) as Record<string, unknown>) : null;

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean, timeoutMs = 10_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > until) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const posts = (method: 'get' | 'post' | 'patch' | 'delete', path: string) => {
  const agent = request(api.getHttpServer());
  return agent[method](`/api/v1/locations/${ids.locationA1}/posts${path}`).set(
    'Authorization',
    `Bearer ${token}`,
  );
};

async function seedTarget(
  opts: { status?: PostTargetStatus; runAt?: Date | null; preparedVersion?: number; stateEnc?: string } = {},
) {
  const post = await db.post.create({
    data: { locationId: ids.locationA1, caption: 'Legenda do post', createdBy: userId },
  });
  return db.postTarget.create({
    data: {
      postId: post.id,
      locationId: ids.locationA1,
      accountId,
      platform: 'FACEBOOK',
      format: 'TEXT',
      status: opts.status ?? 'SCHEDULED',
      runAt: opts.runAt === undefined ? fromNow(8 * MINUTE) : opts.runAt,
      preparedVersion: opts.preparedVersion,
      publishStateEnc: opts.stateEnc,
    },
  });
}

/** Seed + ciclo do dispatcher + espera o worker preparar. */
async function prepared(runAt = fromNow(8 * MINUTE)) {
  const row = await seedTarget({ runAt });
  await tick();
  const done = await waitFor(
    () => target(row.id),
    (t) => t.preparedVersion === 1,
  );
  expect(done.preparedVersion).toBe(1);
  return done;
}

const runPrepare = (data: PrepareJob) =>
  worker.get(FacebookPublishProcessor).process({ id: randomUUID(), name: 'prepare', data } as Job<PostJob>);

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  Object.assign(process.env, testEnv());
  // Outra instância tem a trava: os testes chamam o dispatcher na hora certa.
  await redis.set(LOCK_KEY, 'outra-instancia', 'PX', 600_000);
  scheduler = await createScheduler();
  worker = await createWorker();
  api = await createTestApi();
  queue = worker.get<Queue<PostJob>>(getQueueToken(publishQueueName('FACEBOOK')));
});

beforeEach(async () => {
  await queue.obliterate({ force: true });
  // Destinos de testes anteriores (o banco é o mesmo) não podem entrar no ciclo deste.
  await db.postTarget.updateMany({
    where: { status: { in: ['SCHEDULED', 'QUEUED', 'RETRYING', 'PUBLISHING'] } },
    data: { status: 'CANCELED' },
  });
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  await db.locationUser.updateMany({
    where: { userId, locationId: ids.locationA1 },
    data: { role: 'MANAGER' },
  });
  token = new JwtService().sign(
    { sub: userId, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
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
  const account = await db.socialAccount.create({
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
  });
  accountId = account.id;
  fake = worker.get(PublisherRegistry).get('FACEBOOK') as FakePublisher;
  fake.reset();
});

afterAll(async () => {
  await api.close();
  await worker.close();
  await scheduler.close();
  await redis.del(LOCK_KEY);
  redis.disconnect();
  await db.$disconnect();
});

describe('[AGE-06.1] preparação aos 10 min', () => {
  it('[AGE-06.1] prepara entre 10 min e o horário, uma vez por versão, com o estado cifrado', async () => {
    const later = await seedTarget({ runAt: fromNow(15 * MINUTE) });
    const done = await prepared();

    expect(fake.calls.prepare).toBe(1);
    expect(done.status).toBe('SCHEDULED');
    expect(done.publishStateEnc).not.toContain('prep-');
    expect(stateOf(done.publishStateEnc)).toMatchObject({ preparedId: expect.stringMatching(/^prep-/) });
    expect(await target(later.id)).toMatchObject({ preparedVersion: null, publishStateEnc: null });

    await tick();
    await tick();
    expect(fake.calls.prepare).toBe(1);
    const job = await queue.getJob(prepareJobId(done.id, 1));
    expect(job?.data).toEqual({
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      targetId: done.id,
      version: 1,
    });
    const prepares = (await queue.getJobs(['waiting', 'active', 'completed', 'delayed', 'failed'])).filter(
      (j) => j.name === 'prepare',
    );
    expect(prepares).toHaveLength(1);
  });

  it('[AGE-06.1] a publicação usa o que foi preparado', async () => {
    const row = await prepared(fromNow(8 * MINUTE));
    const preparedId = stateOf(row.publishStateEnc)!.preparedId;
    await db.postTarget.update({ where: { id: row.id }, data: { runAt: new Date() } });
    await tick();
    const done = await waitFor(
      () => target(row.id),
      (t) => t.status === 'PUBLISHED',
    );
    expect(done).toMatchObject({ status: 'PUBLISHED', preparedVersion: null, publishStateEnc: null });
    expect(fake.publishStates).toEqual([{ preparedId }]);
    expect(fake.prepared.size).toBe(0);
  });

  it('[AGE-06.1] conta sem acesso na preparação → ON_HOLD, sem chamar a rede', async () => {
    const row = await seedTarget();
    await db.socialAccount.update({ where: { id: accountId }, data: { status: 'NEEDS_REAUTH' } });
    await runPrepare({ agencyId: ids.agencyA, locationId: ids.locationA1, targetId: row.id, version: 1 });
    expect(await target(row.id)).toMatchObject({ status: 'ON_HOLD', holdReason: 'ACCOUNT_NEEDS_REAUTH' });
    expect(fake.calls.prepare).toBe(0);
  });

  it('[AGE-06.1] rede recusa o acesso na preparação → ON_HOLD e conta NEEDS_REAUTH', async () => {
    fake.willPrepare({ type: 'auth', reason: 'TOKEN_REVOKED' });
    const row = await seedTarget();
    await tick();
    const held = await waitFor(
      () => target(row.id),
      (t) => t.status === 'ON_HOLD',
    );
    expect(held).toMatchObject({
      status: 'ON_HOLD',
      holdReason: 'ACCOUNT_NEEDS_REAUTH',
      preparedVersion: null,
    });
    expect(await db.socialAccount.findUniqueOrThrow({ where: { id: accountId } })).toMatchObject({
      status: 'NEEDS_REAUTH',
    });
  });

  it('[AGE-10.2] destino com estado de um envio anterior não é preparado (o estado nunca vai ao descarte)', async () => {
    const sent = cipher.encrypt(JSON.stringify({ remoteId: 'talvez-publicado' }));
    const row = await seedTarget({ stateEnc: sent });
    await runPrepare({ agencyId: ids.agencyA, locationId: ids.locationA1, targetId: row.id, version: 1 });
    expect(fake.calls.prepare).toBe(0);
    expect(await target(row.id)).toMatchObject({ preparedVersion: null, publishStateEnc: sent });

    const res = await posts('post', `/${row.postId}/cancel`).send({});
    expect(res.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(fake.discarded).toHaveLength(0);
  });

  it('[AGE-02.4] edição durante a preparação: a falha da versão antiga não derruba a nova', async () => {
    fake.latencyMs = 500;
    fake.willPrepare({ type: 'reject', kind: 'CONTENT', messageKey: 'CONTENT_REJECTED' });
    const row = await seedTarget();
    await tick();
    await waitFor(
      async () => fake.calls.prepare,
      (n) => n === 1,
    );
    await db.post.update({ where: { id: row.postId }, data: { version: 2 } });
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(await target(row.id)).toMatchObject({ status: 'SCHEDULED' });
  });

  it('[AGE-06.1] job de versão antiga não prepara', async () => {
    const row = await seedTarget();
    await db.post.update({ where: { id: row.postId }, data: { version: 2 } });
    await runPrepare({ agencyId: ids.agencyA, locationId: ids.locationA1, targetId: row.id, version: 1 });
    expect(fake.calls.prepare).toBe(0);
    expect(await target(row.id)).toMatchObject({ preparedVersion: null });
  });
});

describe('[AGE-02.4] validação de novo na preparação', () => {
  it('[AGE-02.4] regra que mudou desde o agendamento → FAILED sem chamar a rede', async () => {
    const row = await seedTarget();
    // Texto do Facebook não aceita mídia: o post deixou de caber.
    await db.postMedia.create({
      data: { postId: row.postId, locationId: ids.locationA1, assetId: ids.assetA1, position: 0 },
    });
    await tick();
    const failed = await waitFor(
      () => target(row.id),
      (t) => t.status === 'FAILED',
    );
    expect(failed).toMatchObject({
      status: 'FAILED',
      failureReason: 'VALIDATION_FAILED',
      failureMessage: POST_FAILURE_MESSAGES.VALIDATION_FAILED,
    });
    expect(fake.calls.prepare).toBe(0);
    expect(fake.calls.liveIssues).toBe(0);
    const audit = await db.auditLog.findFirst({ where: { action: 'post_target.failed', entityId: row.id } });
    expect(audit?.userId).toBeNull();
  });

  it('[AGE-02.4] regra viva da conta que não passa → FAILED sem upload', async () => {
    fake.liveProblems = [
      { code: 'FIELD_INVALID', field: 'options.privacy', message: 'Privacidade indisponível' },
    ];
    const row = await seedTarget();
    await tick();
    const failed = await waitFor(
      () => target(row.id),
      (t) => t.status === 'FAILED',
    );
    expect(failed).toMatchObject({ failureReason: 'VALIDATION_FAILED' });
    expect(fake.calls.liveIssues).toBe(1);
    expect(fake.calls.prepare).toBe(0);
  });
});

describe('[AGE-06.2] preparação com falha temporária', () => {
  it('[AGE-06.2] falha temporária não muda o destino; no horário, publica pelo caminho completo', async () => {
    fake.willPrepare({ type: 'temporary' });
    const row = await seedTarget();
    const job = { agencyId: ids.agencyA, locationId: ids.locationA1, targetId: row.id, version: 1 };
    await expect(runPrepare(job)).rejects.toThrow();
    expect(await target(row.id)).toMatchObject({ status: 'SCHEDULED', preparedVersion: null });

    await db.postTarget.update({ where: { id: row.id }, data: { runAt: new Date() } });
    await tick();
    const done = await waitFor(
      () => target(row.id),
      (t) => t.status === 'PUBLISHED',
    );
    expect(done.status).toBe('PUBLISHED');
    expect(fake.publishStates).toEqual([null]);
  });
});

describe('[AGE-06.3] horário próximo', () => {
  it('[AGE-06.3] agendado para daqui a 3 min prepara já (kick) e publica em seguida com o preparado', async () => {
    const row = await seedTarget({ status: 'DRAFT', runAt: null });
    const at = new Date(Math.ceil((Date.now() + 3 * MINUTE) / MINUTE) * MINUTE);
    const res = await posts('post', `/${row.postId}/schedule`).send({ at: at.toISOString() });
    expect(res.status).toBe(200);

    const ready = await waitFor(
      () => target(row.id),
      (t) => t.preparedVersion !== null,
    );
    expect(ready).toMatchObject({ status: 'SCHEDULED', preparedVersion: 1 });
    expect(fake.calls.prepare).toBe(1);

    await db.postTarget.update({ where: { id: row.id }, data: { runAt: new Date() } });
    await tick();
    const done = await waitFor(
      () => target(row.id),
      (t) => t.status === 'PUBLISHED',
    );
    expect(done.status).toBe('PUBLISHED');
    expect(fake.publishStates[0]).toMatchObject({ preparedId: expect.stringMatching(/^prep-/) });
  });

  it('[AGE-06.3] publicar agora sai direto, sem esperar preparação', async () => {
    const row = await seedTarget({ status: 'DRAFT', runAt: null });
    const res = await posts('post', `/${row.postId}/schedule`).send({ now: true });
    expect(res.status).toBe(200);
    const done = await waitFor(
      () => target(row.id),
      (t) => t.status === 'PUBLISHED',
    );
    expect(done.status).toBe('PUBLISHED');
    expect(fake.calls.prepare).toBe(0);
    expect(fake.publishStates).toEqual([null]);
  });
});

describe('[AGE-04.3] descarte do preparado', () => {
  it('[AGE-04.3] editar depois de preparar descarta e prepara de novo', async () => {
    const row = await prepared();
    const old = stateOf(row.publishStateEnc)!;

    const res = await posts('patch', `/${row.postId}`).send({ version: 1, caption: 'Legenda corrigida' });
    expect(res.status).toBe(200);
    expect(await target(row.id)).toMatchObject({ preparedVersion: null, publishStateEnc: null });
    await waitFor(
      async () => fake.discarded.length,
      (n) => n === 1,
    );
    expect(fake.discarded).toEqual([old]);

    await tick();
    const again = await waitFor(
      () => target(row.id),
      (t) => t.preparedVersion === 2,
    );
    expect(again.preparedVersion).toBe(2);
    expect(fake.calls.prepare).toBe(2);
    expect(fake.prepared.size).toBe(1);
  });

  it('[AGE-04.3] cancelar descarta o preparado', async () => {
    const row = await prepared();
    const old = stateOf(row.publishStateEnc)!;
    const res = await posts('post', `/${row.postId}/cancel`).send({});
    expect(res.status).toBe(200);
    expect(await target(row.id)).toMatchObject({
      status: 'CANCELED',
      preparedVersion: null,
      publishStateEnc: null,
    });
    await waitFor(
      async () => fake.discarded.length,
      (n) => n === 1,
    );
    expect(fake.discarded).toEqual([old]);
    expect(fake.prepared.size).toBe(0);
  });

  it('[AGE-04.3] reagendar descarta o preparado; o novo horário prepara de novo', async () => {
    const row = await prepared();
    const old = stateOf(row.publishStateEnc)!;
    const at = new Date(Math.ceil((Date.now() + 2 * 60 * MINUTE) / MINUTE) * MINUTE);
    const res = await posts('post', `/${row.postId}/schedule`).send({ at: at.toISOString() });
    expect(res.status).toBe(200);
    expect(await target(row.id)).toMatchObject({
      status: 'SCHEDULED',
      preparedVersion: null,
      publishStateEnc: null,
    });
    await waitFor(
      async () => fake.discarded.length,
      (n) => n === 1,
    );
    expect(fake.discarded).toEqual([old]);
  });

  it('[AGE-04.3] apagar descarta o preparado que restou', async () => {
    const state = { preparedId: 'prep-restante' };
    const row = await seedTarget({
      status: 'FAILED',
      preparedVersion: 1,
      stateEnc: cipher.encrypt(JSON.stringify(state)),
    });
    const res = await posts('delete', `/${row.postId}`);
    expect(res.status).toBe(204);
    await waitFor(
      async () => fake.discarded.length,
      (n) => n === 1,
    );
    expect(fake.discarded).toEqual([state]);
  });

  it('[AGE-04.3] destino que mudou durante a preparação: o que acabou de ir para a rede é descartado', async () => {
    fake.latencyMs = 500;
    const row = await seedTarget();
    await tick();
    await waitFor(
      async () => fake.calls.prepare,
      (n) => n === 1,
    );
    await db.postTarget.update({ where: { id: row.id }, data: { status: 'CANCELED' } });
    await waitFor(
      async () => fake.discarded.length,
      (n) => n === 1,
    );
    expect(fake.discarded).toHaveLength(1);
    expect(fake.prepared.size).toBe(0);
    expect(await target(row.id)).toMatchObject({ preparedVersion: null, publishStateEnc: null });
  });

  it('[AGE-04.3] preparado de outra versão não é usado na publicação', async () => {
    const row = await seedTarget({
      runAt: new Date(),
      preparedVersion: 1,
      stateEnc: cipher.encrypt(JSON.stringify({ preparedId: 'prep-velho' })),
    });
    await db.post.update({ where: { id: row.postId }, data: { version: 2 } });
    await tick();
    const done = await waitFor(
      () => target(row.id),
      (t) => t.status === 'PUBLISHED',
    );
    expect(done.status).toBe('PUBLISHED');
    expect(fake.publishStates).toEqual([null]);
  });
});
