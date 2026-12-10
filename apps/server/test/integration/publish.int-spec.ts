/**
 * Processamento do job `publish` (spec 02, tarefa 6), com Postgres, RLS e Redis reais e o publisher
 * falso: reserva por tentativa, resultado, recusas, acesso, novas tentativas e incerteza.
 */
import { randomUUID } from 'node:crypto';
import { POST_FAILURE_MESSAGES, type PostTargetStatus } from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplicationContext } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorker } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import type { PrismaClient, SocialPlatform } from '../../src/generated/prisma/client';
import { FakePublisher } from '../../src/integrations/social/publishers/fake.publisher';
import { PublisherRegistry } from '../../src/integrations/social/publishers/publisher-registry';
import { type PublishJob, PublishQueue, publishQueueName } from '../../src/modules/posts/publish-queue';
import { FacebookPublishProcessor } from '../../src/modules/posts/publish.processor';
import { MailQueue } from '../../src/modules/users/mail-queue';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

let worker: INestApplicationContext;
let db: PrismaClient;
let ids: TenantFixture;
let userId: string;
let grantId: string;
let accountId: string;
let fake: FakePublisher;
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });

const MINUTE = 60_000;
const CAPTION = 'Legenda secreta do post';

const job = (targetId: string, attempt: number, extra: Record<string, unknown> = {}) =>
  ({
    id: randomUUID(),
    name: 'publish',
    data: { agencyId: ids.agencyA, locationId: ids.locationA1, targetId, attempt, ...extra },
  }) as Job<PublishJob>;

const run = (targetId: string, attempt = 1, extra: Record<string, unknown> = {}) =>
  worker.get(FacebookPublishProcessor).process(job(targetId, attempt, extra));

/** Destino do Facebook (texto) já reservado pelo dispatcher: `QUEUED` com a tentativa pedida. */
async function seedTarget(opts: { status?: PostTargetStatus; attempt?: number; autoRetries?: number } = {}) {
  const post = await db.post.create({
    data: { locationId: ids.locationA1, caption: CAPTION, createdBy: userId },
  });
  return db.postTarget.create({
    data: {
      postId: post.id,
      locationId: ids.locationA1,
      accountId,
      platform: 'FACEBOOK',
      format: 'TEXT',
      status: opts.status ?? 'QUEUED',
      attempt: opts.attempt ?? 1,
      autoRetries: opts.autoRetries ?? 0,
      runAt: new Date(Date.now() - 5_000),
      queuedAt: new Date(),
    },
  });
}

const target = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id } });
const logs = (action: string) =>
  db.auditLog.findMany({ where: { agencyId: ids.agencyA, action }, orderBy: { createdAt: 'asc' } });

beforeAll(async () => {
  db = superClient();
  Object.assign(process.env, testEnv());
  worker = await createWorker();
});

beforeEach(async () => {
  vi.restoreAllMocks();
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
  grantId = grant.id;
  const account = await db.socialAccount.create({
    data: {
      locationId: ids.locationA1,
      grantId,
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

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await worker.close();
  await db.$disconnect();
});

describe('[AGE-10.1] um envio por tentativa', () => {
  it('[AGE-10.1] job com attempt antigo não faz nada', async () => {
    const row = await seedTarget({ attempt: 2 });
    await run(row.id, 1);
    expect(fake.calls.publish).toBe(0);
    expect(await target(row.id)).toMatchObject({ status: 'QUEUED', attempt: 2, startedAt: null });
  });

  it('[AGE-10.1] job repetido depois de publicado não publica de novo', async () => {
    const row = await seedTarget();
    await run(row.id, 1);
    await run(row.id, 1);
    expect(fake.posted).toHaveLength(1);
    expect(await logs('post_target.published')).toHaveLength(1);
  });

  it('[AGE-10.1] dois workers no mesmo job ao mesmo tempo: uma publicação', async () => {
    fake.latencyMs = 150;
    const row = await seedTarget();
    await Promise.all([run(row.id, 1), run(row.id, 1)]);
    expect(fake.calls.publish).toBe(1);
    expect(fake.posted).toHaveLength(1);
    expect((await target(row.id)).status).toBe('PUBLISHED');
  });

  it('[AGE-10.1][AGE-NF6] o tenant do job limita o alcance: destino de outra sub-conta fica intacto', async () => {
    const row = await seedTarget();
    await worker.get(FacebookPublishProcessor).process({
      ...job(row.id, 1),
      data: { ...job(row.id, 1).data, locationId: ids.locationA2 },
    } as Job<PublishJob>);
    expect(fake.calls.publish).toBe(0);
    expect((await target(row.id)).status).toBe('QUEUED');
  });
});

describe('[AGE-07.5] sucesso', () => {
  it('[AGE-07.5][AGE-05.4][AGE-12.2] grava id, link e instantes; auditoria de sistema sem conteúdo', async () => {
    const row = await seedTarget();
    await run(row.id, 1);
    const done = await target(row.id);
    const [posted] = fake.posted;
    expect(done).toMatchObject({
      status: 'PUBLISHED',
      externalId: posted!.externalId,
      permalink: `https://social.invalid/facebook/${posted!.externalId}`,
      publishStateEnc: null,
      leaseUntil: null,
      runAt: row.runAt,
    });
    expect(done.startedAt).toBeInstanceOf(Date);
    expect(done.sendStartedAt).toBeInstanceOf(Date);
    expect(done.publishedAt!.getTime()).toBeGreaterThanOrEqual(done.startedAt!.getTime());
    const post = await db.post.findUniqueOrThrow({ where: { id: row.postId } });
    expect(post.status).toBe('PUBLISHED');

    const [log] = await logs('post_target.published');
    expect(log).toMatchObject({
      userId: null,
      locationId: ids.locationA1,
      entity: 'post_target',
      entityId: row.id,
      data: { postId: row.postId, accountId, platform: 'FACEBOOK', format: 'TEXT', attempt: 1 },
    });
    const text = JSON.stringify(log!.data);
    expect(text).not.toContain('Legenda');
    expect(text).not.toContain('token');
  });
});

describe('[AGE-08.3] recusa da rede', () => {
  it('[AGE-08.3] conteúdo recusado → FAILED CONTENT_REJECTED com mensagem pt-BR, sem nova tentativa', async () => {
    fake.will({ type: 'reject', kind: 'CONTENT', messageKey: 'CAPTION_REJECTED' });
    const row = await seedTarget();
    await run(row.id, 1);
    expect(await target(row.id)).toMatchObject({
      status: 'FAILED',
      failureReason: 'CONTENT_REJECTED',
      failureMessage: POST_FAILURE_MESSAGES.CAPTION_REJECTED,
      nextAttemptAt: null,
      autoRetries: 0,
    });
    expect(fake.calls.publish).toBe(1);
    const [log] = await logs('post_target.failed');
    expect(log).toMatchObject({ userId: null, data: { reason: 'CONTENT_REJECTED' } });
  });

  it('[AGE-08.3] mídia recusada → FAILED MEDIA_REJECTED', async () => {
    fake.will({ type: 'reject', kind: 'MEDIA', messageKey: 'MEDIA_FORMAT_UNSUPPORTED' });
    const row = await seedTarget();
    await run(row.id, 1);
    expect(await target(row.id)).toMatchObject({
      status: 'FAILED',
      failureReason: 'MEDIA_REJECTED',
      failureMessage: POST_FAILURE_MESSAGES.MEDIA_FORMAT_UNSUPPORTED,
    });
  });
});

describe('[AGE-08.4] acesso', () => {
  it('[AGE-08.4] rede recusa o acesso → conta NEEDS_REAUTH e destino ON_HOLD', async () => {
    vi.spyOn(worker.get(MailQueue), 'enqueueConnectionNotice').mockResolvedValue();
    fake.will({ type: 'auth', reason: 'TOKEN_REVOKED' });
    const row = await seedTarget();
    await run(row.id, 1);
    expect(await target(row.id)).toMatchObject({
      status: 'ON_HOLD',
      holdReason: 'ACCOUNT_NEEDS_REAUTH',
      leaseUntil: null,
    });
    expect(await db.socialAccount.findUniqueOrThrow({ where: { id: accountId } })).toMatchObject({
      status: 'NEEDS_REAUTH',
      statusReason: 'TOKEN_REVOKED',
    });
    const [log] = await logs('post_target.held');
    expect(log).toMatchObject({ userId: null, data: { reason: 'ACCOUNT_NEEDS_REAUTH' } });
  });

  it('[AGE-09.1] conta que não está ACTIVE → ON_HOLD sem chamar a rede', async () => {
    await db.socialAccount.update({
      where: { id: accountId },
      data: { status: 'DISCONNECTED', grantId: null },
    });
    const row = await seedTarget();
    await run(row.id, 1);
    expect(fake.calls.publish).toBe(0);
    expect(await target(row.id)).toMatchObject({ status: 'ON_HOLD', holdReason: 'ACCOUNT_DISCONNECTED' });
  });
});

describe('[AGE-08.1] novas tentativas', () => {
  it('[AGE-08.1][AGE-08.2] temporário antes do envio → RETRYING com 1, 2, 5, 10 e 30 min; depois PLATFORM_UNAVAILABLE', async () => {
    const t0 = new Date('2027-03-01T12:00:00.000Z');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(t0);
    const row = await seedTarget();
    const waits: number[] = [];
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      fake.will({ type: 'temporary', kind: 'SERVER_ERROR' });
      // O dispatcher (tarefa 7) reserva de novo com attempt + 1.
      if (attempt > 1) {
        await db.postTarget.update({ where: { id: row.id }, data: { status: 'QUEUED', attempt } });
      }
      await run(row.id, attempt);
      const now = await target(row.id);
      if (attempt <= 5) {
        expect(now).toMatchObject({ status: 'RETRYING', autoRetries: attempt, sendStartedAt: null });
        waits.push((now.nextAttemptAt!.getTime() - t0.getTime()) / MINUTE);
      } else {
        expect(now).toMatchObject({
          status: 'FAILED',
          failureReason: 'PLATFORM_UNAVAILABLE',
          failureMessage: POST_FAILURE_MESSAGES.PLATFORM_UNAVAILABLE,
        });
      }
    }
    expect(waits).toEqual([1, 2, 5, 10, 30]);
    expect(fake.posted).toHaveLength(0);
    // Relógio parado: as linhas têm o mesmo instante, então a ordem vem da tentativa.
    const retrying = (await logs('post_target.retrying')).sort(
      (a, b) => (a.data as { retry: number }).retry - (b.data as { retry: number }).retry,
    );
    expect(retrying).toHaveLength(5);
    expect(retrying[0]).toMatchObject({ userId: null, data: { reason: 'SERVER_ERROR', retry: 1 } });
    expect(await logs('post_target.failed')).toHaveLength(1);
  });

  it('[AGE-10.2][AGE-NF6] temporário depois do envio → não repete sozinho; estado cifrado no banco', async () => {
    fake.will({ type: 'temporary', kind: 'TIMEOUT', afterSend: true });
    const row = await seedTarget();
    const before = Date.now();
    await run(row.id, 1);
    const now = await target(row.id);
    expect(now).toMatchObject({ status: 'PUBLISHING', autoRetries: 0, nextAttemptAt: null });
    expect(now.sendStartedAt).toBeInstanceOf(Date);
    // Prazo vencido: o dispatcher manda verificar (Regra 7b), não repetir.
    expect(now.leaseUntil!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(now.leaseUntil!.getTime()).toBeGreaterThanOrEqual(before - 1_000);
    expect(fake.calls.publish).toBe(1);
    expect(await logs('post_target.retrying')).toHaveLength(0);

    const remoteId = fake.posted[0]!.externalId;
    expect(now.publishStateEnc).toBeTruthy();
    expect(now.publishStateEnc).not.toContain(remoteId);
    expect(JSON.parse(cipher.decrypt(now.publishStateEnc!))).toEqual({ remoteId });
  });
});

describe('[AGE-NF6] payload do job', () => {
  it('[AGE-NF6] o job leva só ids, com jobId por tentativa', async () => {
    const queue = worker.get<Queue>(getQueueToken(publishQueueName('INSTAGRAM')));
    const add = vi.spyOn(queue, 'add').mockResolvedValue({} as Job);
    const targetId = randomUUID();
    await worker
      .get(PublishQueue)
      .enqueuePublish(
        'INSTAGRAM',
        { agencyId: ids.agencyA, locationId: ids.locationA1, targetId, attempt: 3 },
        30_000,
      );
    expect(add).toHaveBeenCalledOnce();
    const [name, data, opts] = add.mock.calls[0]!;
    expect(name).toBe('publish');
    expect(Object.keys(data as object).sort()).toEqual(['agencyId', 'attempt', 'locationId', 'targetId']);
    expect(opts).toMatchObject({ jobId: `publish-${targetId}-3`, delay: 30_000, attempts: 1 });
  });

  it('[AGE-NF6] payload com campo a mais (um token) é recusado sem tocar no destino', async () => {
    const row = await seedTarget();
    await expect(run(row.id, 1, { accessToken: 'vazado' })).rejects.toThrow();
    await expect(
      worker.get(PublishQueue).enqueuePublish('FACEBOOK', {
        ...job(row.id, 1).data,
        caption: CAPTION,
      } as PublishJob),
    ).rejects.toThrow();
    expect(fake.calls.publish).toBe(0);
    expect((await target(row.id)).status).toBe('QUEUED');
  });
});

describe('fila por rede', () => {
  it('[AGE-NF5] uma fila publish-<rede> para cada rede', () => {
    const platforms: SocialPlatform[] = ['FACEBOOK', 'INSTAGRAM', 'TIKTOK', 'YOUTUBE'];
    for (const platform of platforms) {
      expect(worker.get<Queue>(getQueueToken(publishQueueName(platform))).name).toBe(
        `publish-${platform.toLowerCase()}`,
      );
    }
  });
});
