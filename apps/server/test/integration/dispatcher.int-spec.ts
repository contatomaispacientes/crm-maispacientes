/**
 * Dispatcher e verificação antes de repetir (spec 02, tarefa 7), com Postgres, RLS e Redis reais,
 * o scheduler, o worker consumindo as filas e o publisher falso.
 */
import { randomUUID } from 'node:crypto';
import { POST_FAILURE_MESSAGES, type PostTargetStatus } from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import Redis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createScheduler, createWorker } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { FakePublisher } from '../../src/integrations/social/publishers/fake.publisher';
import { PublisherRegistry } from '../../src/integrations/social/publishers/publisher-registry';
import { ProviderTemporaryError } from '../../src/integrations/social/social-provider';
import { PostDispatcher } from '../../src/modules/posts/post-dispatcher';
import {
  type PublishJob,
  publishJobId,
  publishQueueName,
  verifyJobId,
} from '../../src/modules/posts/publish-queue';
import { FacebookPublishProcessor } from '../../src/modules/posts/publish.processor';
import { Dispatcher } from '../../src/modules/scheduling/dispatcher';
import { LOCK_KEY } from '../../src/modules/scheduling/scheduler-keys';
import { SchedulerService } from '../../src/modules/scheduling/scheduler.service';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

const SECOND = 1_000;
const MINUTE = 60_000;
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });

let db: PrismaClient;
let redis: Redis;
let scheduler: INestApplicationContext;
let worker: INestApplicationContext;
let api: INestApplication;
let queue: Queue<PublishJob>;
let fake: FakePublisher;
let ids: TenantFixture;
let userId: string;
let accountId: string;

const ago = (ms: number) => new Date(Date.now() - ms);
const fromNow = (ms: number) => new Date(Date.now() + ms);
const tick = () => scheduler.get(Dispatcher).tick();
const target = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id } });
const postedFor = (targetId: string) => fake.posted.filter((p) => p.targetId === targetId);

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean, timeoutMs = 10_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > until) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function seedTarget(
  opts: {
    status?: PostTargetStatus;
    runAt?: Date | null;
    attempt?: number;
    queuedAt?: Date;
    leaseUntil?: Date;
    sendStartedAt?: Date;
    nextAttemptAt?: Date;
  } = {},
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
      runAt: opts.runAt === undefined ? fromNow(30 * SECOND) : opts.runAt,
      attempt: opts.attempt ?? 0,
      queuedAt: opts.queuedAt,
      leaseUntil: opts.leaseUntil,
      sendStartedAt: opts.sendStartedAt,
      startedAt: opts.sendStartedAt,
      nextAttemptAt: opts.nextAttemptAt,
    },
  });
}

/** Destino que estava `PUBLISHING` quando o worker sumiu: prazo vencido. */
const seedAbandoned = (sendStartedAt?: Date) =>
  seedTarget({
    status: 'PUBLISHING',
    runAt: ago(10 * MINUTE),
    attempt: 1,
    queuedAt: ago(10 * MINUTE),
    leaseUntil: ago(SECOND),
    sendStartedAt,
  });

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  Object.assign(process.env, testEnv());
  // Outra instância tem a trava: o ciclo de fundo deste scheduler não despacha. Os testes chamam
  // o dispatcher na hora certa.
  await redis.set(LOCK_KEY, 'outra-instancia', 'PX', 600_000);
  scheduler = await createScheduler();
  worker = await createWorker();
  api = await createTestApi();
  queue = worker.get<Queue<PublishJob>>(getQueueToken(publishQueueName('FACEBOOK')));
});

/** Repete uma escrita que esbarrou em deadlock com o worker (P2034). */
async function retryOnConflict<T>(write: () => Promise<T>, attempts = 5): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await write();
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2034' || i >= attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * i));
    }
  }
}

beforeEach(async () => {
  vi.restoreAllMocks();
  // O dispatcher varre todas as sub-contas: o que sobrou pendente dos testes anteriores voltaria à
  // fila no meio deste (no CI, mais lento, isso aparecia como job ou publicação a mais).
  // O worker pode estar terminando um job do teste anterior e travar o mesmo post: o conflito
  // (P2034, deadlock/serialização) se resolve tentando de novo.
  await retryOnConflict(() =>
    db.postTarget.updateMany({
      where: { status: { in: ['SCHEDULED', 'QUEUED', 'PUBLISHING', 'RETRYING', 'ON_HOLD'] } },
      data: { status: 'CANCELED' },
    }),
  );
  await retryOnConflict(() =>
    db.postComment.updateMany({
      where: { status: { in: ['PENDING', 'SENDING', 'RETRYING'] } },
      data: { status: 'FAILED' },
    }),
  );
  await queue.obliterate({ force: true });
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

describe('[AGE-05.2] despacho no horário', () => {
  it('[AGE-05.2] destino vencendo em 60 s é reservado uma vez e enfileirado com o atraso certo', async () => {
    const row = await seedTarget({ runAt: fromNow(45 * SECOND) });
    const later = await seedTarget({ runAt: fromNow(5 * MINUTE) });
    await tick();
    await tick();

    expect(await target(row.id)).toMatchObject({ status: 'QUEUED', attempt: 1 });
    expect((await target(row.id)).queuedAt).not.toBeNull();
    const job = await queue.getJob(publishJobId(row.id, 1));
    expect(job?.data).toEqual({
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      targetId: row.id,
      attempt: 1,
    });
    expect(job?.opts.delay).toBeGreaterThan(40 * SECOND);
    expect(job?.opts.delay).toBeLessThanOrEqual(45 * SECOND);
    expect(await queue.getJob(publishJobId(row.id, 2))).toBeUndefined();
    expect(await target(later.id)).toMatchObject({ status: 'SCHEDULED', attempt: 0 });
  });

  it('[AGE-05.2] vencido agora é publicado pelo worker uma vez', async () => {
    const row = await seedTarget({ runAt: ago(SECOND) });
    await tick();
    const done = await waitFor(
      () => target(row.id),
      (t) => t.status === 'PUBLISHED',
    );
    expect(done.status).toBe('PUBLISHED');
    expect(postedFor(row.id)).toHaveLength(1);
  });

  it('[AGE-05.2] reserva de nova tentativa usa next_attempt_at, e o SCHEDULED ignora o next_attempt_at antigo', async () => {
    const retrying = await seedTarget({
      status: 'RETRYING',
      runAt: ago(10 * MINUTE),
      attempt: 1,
      nextAttemptAt: fromNow(30 * SECOND),
    });
    // Reagendado depois de uma nova tentativa: o next_attempt_at velho não adianta o horário.
    const rescheduled = await seedTarget({ runAt: fromNow(50 * SECOND), nextAttemptAt: ago(5 * MINUTE) });
    await tick();
    const retryJob = await queue.getJob(publishJobId(retrying.id, 2));
    expect(retryJob?.opts.delay).toBeGreaterThan(25 * SECOND);
    const rescheduledJob = await queue.getJob(publishJobId(rescheduled.id, 1));
    expect(rescheduledJob?.opts.delay).toBeGreaterThan(45 * SECOND);
    expect((await target(rescheduled.id)).nextAttemptAt).toBeNull();
  });

  it('[AGE-05.2] edição concorrente com a reserva não despacha o horário antigo', async () => {
    const row = await seedTarget({ runAt: fromNow(20 * SECOND) });
    let ticking: Promise<void> | undefined;
    await db.$transaction(async (tx) => {
      // A edição (Regra 1) trava o post primeiro; a reserva espera.
      await tx.$queryRaw`SELECT id FROM posts WHERE id = ${row.postId}::uuid FOR UPDATE`;
      ticking = tick();
      await new Promise((resolve) => setTimeout(resolve, 500));
      await tx.postTarget.update({ where: { id: row.id }, data: { runAt: fromNow(2 * 60 * MINUTE) } });
    });
    await ticking;
    expect(await target(row.id)).toMatchObject({ status: 'SCHEDULED', attempt: 0 });
    expect(await queue.getJob(publishJobId(row.id, 1))).toBeUndefined();
  });

  it('[AGE-06.3] publicar agora sai sem esperar o ciclo (kick na api)', async () => {
    const row = await seedTarget({ runAt: new Date() });
    await runInTenant({ agencyId: ids.agencyA, locationId: ids.locationA1 }, () =>
      api.get(PostDispatcher).kick(ids.locationA1, [row.id]),
    );
    expect(await target(row.id)).toMatchObject({ status: 'QUEUED', attempt: 1 });
    const done = await waitFor(
      () => target(row.id),
      (t) => t.status === 'PUBLISHED',
    );
    expect(done.status).toBe('PUBLISHED');
  });

  it('[AGE-05.2] kick de outra sub-conta não reserva nada (RLS)', async () => {
    const row = await seedTarget({ runAt: new Date() });
    await runInTenant({ agencyId: ids.agencyB, locationId: ids.locationB1 }, () =>
      api.get(PostDispatcher).kick(ids.locationB1, [row.id]),
    );
    expect(await target(row.id)).toMatchObject({ status: 'SCHEDULED', attempt: 0 });
  });
});

describe('[AGE-05.3] volta depois de uma parada', () => {
  it('[AGE-05.3] vencido há 20 min é publicado e há 40 min fica ON_HOLD OVERDUE', async () => {
    const recent = await seedTarget({ runAt: ago(20 * MINUTE) });
    const old = await seedTarget({ runAt: ago(40 * MINUTE) });
    await tick();

    expect(await target(old.id)).toMatchObject({ status: 'ON_HOLD', holdReason: 'OVERDUE', attempt: 0 });
    const done = await waitFor(
      () => target(recent.id),
      (t) => t.status === 'PUBLISHED',
    );
    expect(done.status).toBe('PUBLISHED');
    expect(postedFor(old.id)).toHaveLength(0);

    const held = await db.auditLog.findMany({ where: { agencyId: ids.agencyA, action: 'post_target.held' } });
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ userId: null, locationId: ids.locationA1 });
    expect(held[0]!.data).toMatchObject({ reason: 'OVERDUE', targetIds: [old.id] });
    expect(JSON.stringify(held[0]!.data)).not.toContain('Legenda');
  });
});

describe('[AGE-09.1] retenção de segurança', () => {
  it('[AGE-09.1] destino de conta NEEDS_REAUTH vira ON_HOLD com o motivo e não é enfileirado', async () => {
    const scheduled = await seedTarget({ runAt: ago(SECOND) });
    const queued = await seedTarget({ status: 'QUEUED', attempt: 1, queuedAt: new Date() });
    await db.socialAccount.update({ where: { id: accountId }, data: { status: 'NEEDS_REAUTH' } });
    await tick();

    expect(await target(scheduled.id)).toMatchObject({
      status: 'ON_HOLD',
      holdReason: 'ACCOUNT_NEEDS_REAUTH',
    });
    expect(await target(queued.id)).toMatchObject({ status: 'ON_HOLD', holdReason: 'ACCOUNT_NEEDS_REAUTH' });
    expect(await queue.getJob(publishJobId(scheduled.id, 1))).toBeUndefined();
    expect(fake.calls.publish).toBe(0);
  });

  it('[AGE-09.1] conta DISCONNECTED retém com ACCOUNT_DISCONNECTED', async () => {
    const row = await seedTarget({ runAt: fromNow(MINUTE * 5) });
    await db.socialAccount.update({ where: { id: accountId }, data: { status: 'DISCONNECTED' } });
    await tick();
    expect(await target(row.id)).toMatchObject({ status: 'ON_HOLD', holdReason: 'ACCOUNT_DISCONNECTED' });
  });
});

describe('[AGE-05.1] recuperação de jobs perdidos', () => {
  it('[AGE-05.1] Redis esvaziado com destino QUEUED: reenfileirado com o mesmo jobId e publicado uma vez', async () => {
    const row = await seedTarget({
      status: 'QUEUED',
      runAt: ago(3 * MINUTE),
      attempt: 3,
      queuedAt: ago(3 * MINUTE),
    });
    await tick();
    await tick();
    const done = await waitFor(
      () => target(row.id),
      (t) => t.status === 'PUBLISHED',
    );
    expect(done).toMatchObject({ status: 'PUBLISHED', attempt: 3 });
    await tick();
    expect(postedFor(row.id)).toHaveLength(1);
    expect(await queue.getJob(publishJobId(row.id, 3))).toBeDefined();
  });

  it('[AGE-10.1] job que ainda existe não é duplicado pela recuperação', async () => {
    const row = await seedTarget({
      status: 'QUEUED',
      runAt: ago(3 * MINUTE),
      attempt: 1,
      queuedAt: ago(3 * MINUTE),
    });
    await queue.add(
      'publish',
      { agencyId: ids.agencyA, locationId: ids.locationA1, targetId: row.id, attempt: 1 },
      {
        jobId: publishJobId(row.id, 1),
        delay: 10 * MINUTE,
      },
    );
    await tick();
    expect(await queue.getDelayedCount()).toBe(1);
    expect(await queue.getWaitingCount()).toBe(0);
  });

  it('[AGE-05.1] QUEUED recente não é reenfileirado', async () => {
    const row = await seedTarget({
      status: 'QUEUED',
      runAt: ago(30 * SECOND),
      attempt: 1,
      queuedAt: ago(30 * SECOND),
    });
    await tick();
    expect(await queue.getJob(publishJobId(row.id, 1))).toBeUndefined();
  });
});

describe('[AGE-10.2] verificação antes de repetir', () => {
  it('[AGE-10.2] PUBLISHING com prazo vencido → verify acha o post e marca PUBLISHED sem publicar de novo', async () => {
    const row = await seedAbandoned(ago(6 * MINUTE));
    fake.posted.push({
      externalId: 'fake-facebook-achado',
      targetId: row.id,
      platform: 'FACEBOOK',
      at: ago(6 * MINUTE),
    });
    await tick();
    const done = await waitFor(
      () => target(row.id),
      (t) => t.status === 'PUBLISHED',
    );
    expect(done).toMatchObject({ status: 'PUBLISHED', externalId: 'fake-facebook-achado', attempt: 1 });
    // Pelo destino, não pelo contador global: no CI, um job atrasado de outro teste pode publicar
    // no meio deste e somar em `calls.publish`.
    expect(fake.posted.filter((p) => p.targetId === row.id)).toHaveLength(1);
    expect(fake.calls.verify).toBe(1);
  });

  it('[AGE-10.2] verify sem send_started_at repete sem consultar a rede', async () => {
    const row = await seedAbandoned();
    await tick();
    const done = await waitFor(
      () => target(row.id),
      (t) => t.status === 'RETRYING',
    );
    expect(done).toMatchObject({ status: 'RETRYING', autoRetries: 1, leaseUntil: null });
    expect(fake.calls.verify).toBe(0);
  });

  it('[AGE-10.2] rede diz que não saiu → nova tentativa (Regra 8)', async () => {
    const row = await seedAbandoned(ago(6 * MINUTE));
    await tick();
    const done = await waitFor(
      () => target(row.id),
      (t) => t.status === 'RETRYING',
    );
    expect(done).toMatchObject({ status: 'RETRYING', autoRetries: 1, sendStartedAt: null });
    expect(fake.calls.verify).toBe(1);
  });

  it('[AGE-10.3] UNKNOWN → FAILED PUBLISH_UNCONFIRMED com a mensagem, sem publicar de novo', async () => {
    fake.willVerify({ status: 'UNKNOWN' });
    const row = await seedAbandoned(ago(6 * MINUTE));
    await tick();
    const done = await waitFor(
      () => target(row.id),
      (t) => t.status === 'FAILED',
    );
    expect(done).toMatchObject({
      status: 'FAILED',
      failureReason: 'PUBLISH_UNCONFIRMED',
      failureMessage: POST_FAILURE_MESSAGES.PUBLISH_UNCONFIRMED,
    });
    expect(done.failureMessage).toContain('Confira na rede antes de tentar de novo');
    expect(fake.calls.publish).toBe(0);
  });

  it('[AGE-10.2] IN_PROGRESS (ou erro temporário) reconsulta em 1 min pelo dispatcher, até achar o post', async () => {
    fake.willVerify({ status: 'IN_PROGRESS' }, new ProviderTemporaryError('SERVER_ERROR'));
    const row = await seedAbandoned(ago(5 * MINUTE));

    for (let round = 1; round <= 2; round += 1) {
      await tick();
      const waiting = await waitFor(
        () => target(row.id),
        (t) => fake.calls.verify === round && t.leaseUntil! > new Date(),
      );
      expect(waiting.status).toBe('PUBLISHING');
      const left = waiting.leaseUntil!.getTime() - Date.now();
      expect(left).toBeGreaterThan(50 * SECOND);
      expect(left).toBeLessThanOrEqual(60 * SECOND);
      // Passa o minuto: o prazo vence e o próximo ciclo manda outra consulta (job novo).
      await db.postTarget.update({ where: { id: row.id }, data: { leaseUntil: ago(SECOND) } });
    }

    fake.posted.push({
      externalId: 'fake-facebook-saiu',
      targetId: row.id,
      platform: 'FACEBOOK',
      at: new Date(),
    });
    await tick();
    const done = await waitFor(
      () => target(row.id),
      (t) => t.status === 'PUBLISHED',
    );
    expect(done).toMatchObject({ status: 'PUBLISHED', externalId: 'fake-facebook-saiu' });
    expect(fake.calls.verify).toBe(3);
    expect(fake.calls.publish).toBe(0);
    const verifies = (await queue.getJobs(['completed'])).filter((j) => j.name === 'verify');
    expect(new Set(verifies.map((j) => j.id)).size).toBe(3);
  });

  it('[AGE-10.3] IN_PROGRESS depois de 30 min desde o envio → PUBLISH_UNCONFIRMED', async () => {
    fake.willVerify({ status: 'IN_PROGRESS' });
    const row = await seedAbandoned(ago(31 * MINUTE));
    await tick();
    const done = await waitFor(
      () => target(row.id),
      (t) => t.status === 'FAILED',
    );
    expect(done).toMatchObject({ status: 'FAILED', failureReason: 'PUBLISH_UNCONFIRMED' });
  });

  it('[AGE-10.1] ciclos seguidos sobre o mesmo prazo vencido mandam um verify só', async () => {
    const row = await seedAbandoned(ago(6 * MINUTE));
    const lease = (await target(row.id)).leaseUntil!;
    await Promise.all([tick(), tick()]);
    await tick();
    expect(await queue.getJob(verifyJobId(row.id, 1, lease))).toBeDefined();
    await waitFor(
      () => target(row.id),
      (t) => t.status === 'RETRYING',
    );
    await tick();
    const verifies = (await queue.getJobs(['waiting', 'active', 'completed', 'delayed', 'failed'])).filter(
      (j) => j.name === 'verify',
    );
    expect(verifies).toHaveLength(1);
    expect(fake.calls.verify).toBe(1);
  });

  it('[AGE-10.1] verify com prazo ainda valendo não faz nada (o worker segue com o envio)', async () => {
    const row = await seedTarget({
      status: 'PUBLISHING',
      runAt: ago(MINUTE),
      attempt: 1,
      leaseUntil: fromNow(4 * MINUTE),
      sendStartedAt: ago(SECOND),
    });
    await worker.get(FacebookPublishProcessor).process({
      id: randomUUID(),
      name: 'verify',
      data: { agencyId: ids.agencyA, locationId: ids.locationA1, targetId: row.id, attempt: 1 },
    } as Job<PublishJob>);
    expect(await target(row.id)).toMatchObject({ status: 'PUBLISHING' });
    expect(fake.calls.verify).toBe(0);
  });
});

describe('[AGE-NF1] scheduler', () => {
  it('[AGE-NF1] scheduler sem a trava não despacha; com a trava, despacha', async () => {
    const row = await seedTarget({ runAt: ago(SECOND) });
    const service = scheduler.get(SchedulerService);
    expect(service.isLeader).toBe(false);
    expect(await service.dispatchIfLeader()).toBe(false);
    expect(await target(row.id)).toMatchObject({ status: 'SCHEDULED' });

    await redis.del(LOCK_KEY);
    await service.tick();
    try {
      expect(service.isLeader).toBe(true);
      expect(await service.dispatchIfLeader()).toBe(true);
      expect((await target(row.id)).status).not.toBe('SCHEDULED');
    } finally {
      await redis.set(LOCK_KEY, 'outra-instancia', 'PX', 600_000);
      await service.tick();
      expect(service.isLeader).toBe(false);
    }
  });

  it('[AGE-05.1] o desligamento espera o ciclo em andamento', async () => {
    const other = await createScheduler();
    const dispatcher = other.get(Dispatcher);
    let finished = false;
    vi.spyOn(dispatcher as unknown as { run: () => Promise<void> }, 'run').mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => {
            finished = true;
            resolve();
          }, 300),
        ),
    );
    void dispatcher.tick();
    await other.close();
    expect(finished).toBe(true);
  });
});
