/**
 * Primeiro comentário depois do post (spec 03, tarefa 7; Regra 4), com Postgres, RLS e Redis reais,
 * o worker consumindo as filas, o dispatcher e o publisher falso: criação na transação do
 * `PUBLISHED`, envio único, novas tentativas, verificação depois de queda, falhas definitivas,
 * recuperação de job perdido, `PostDetail` e o texto fora de logs, auditoria e payloads.
 */
import { randomUUID } from 'node:crypto';
import { POST_COMMENT_MESSAGES, type PostDetail, type PostCommentStatus } from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import { type INestApplication, type INestApplicationContext, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Job, Queue } from 'bullmq';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createScheduler, createWorker } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient, SocialPlatform } from '../../src/generated/prisma/client';
import { FakePublisher } from '../../src/integrations/social/publishers/fake.publisher';
import { PublisherRegistry } from '../../src/integrations/social/publishers/publisher-registry';
import { ProviderTemporaryError } from '../../src/integrations/social/social-provider';
import { AppPrismaService } from '../../src/prisma/app-prisma.service';
import { CommentService, COMMENT_RETRY_DELAYS_MIN } from '../../src/modules/posts/comment.service';
import {
  commentJobId,
  type PostJob,
  type PublishJob,
  publishQueueName,
} from '../../src/modules/posts/publish-queue';
import {
  FacebookPublishProcessor,
  InstagramPublishProcessor,
} from '../../src/modules/posts/publish.processor';
import { Dispatcher } from '../../src/modules/scheduling/dispatcher';
import { LOCK_KEY } from '../../src/modules/scheduling/scheduler-keys';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET, TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

const SECOND = 1_000;
const MINUTE = 60_000;
const COMMENT = 'Comentário secreto #saude';
const CAPTION = 'Legenda do post';
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });

let db: PrismaClient;
let redis: Redis;
let worker: INestApplicationContext;
let scheduler: INestApplicationContext;
let api: INestApplication;
let queues: Record<'FACEBOOK' | 'INSTAGRAM', Queue<PostJob>>;
let fb: FakePublisher;
let ig: FakePublisher;
let ids: TenantFixture;
let userId: string;
let fbAccount: string;
let igAccount: string;

const ago = (ms: number) => new Date(Date.now() - ms);
const tick = () => scheduler.get(Dispatcher).tick();
const comment = (targetId: string) => db.postComment.findUnique({ where: { targetId } });
const target = (id: string) => db.postTarget.findUniqueOrThrow({ where: { id } });
/** Os comentários que "saíram na rede" para o destino (o dispatcher também vê os de outros testes). */
const commentsOf = (targetId: string) =>
  [...fb.comments, ...ig.comments].filter((c) => c.targetId === targetId);
const logs = (action: string) =>
  db.auditLog.findMany({ where: { agencyId: ids.agencyA, action }, orderBy: { createdAt: 'asc' } });

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean, timeoutMs = 10_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > until) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const jobOf = (name: string, targetId: string, attempt: number, locationId = ids.locationA1) =>
  ({
    id: randomUUID(),
    name,
    data: { agencyId: ids.agencyA, locationId, targetId, attempt },
  }) as Job<PublishJob>;

const processor = (platform: SocialPlatform) =>
  platform === 'INSTAGRAM' ? worker.get(InstagramPublishProcessor) : worker.get(FacebookPublishProcessor);

/** Job `comment` processado na hora (sem fila). */
const send = (targetId: string, attempt: number, platform: SocialPlatform = 'FACEBOOK') =>
  processor(platform).process(jobOf('comment', targetId, attempt));
const verify = (targetId: string, attempt: number, platform: SocialPlatform = 'FACEBOOK') =>
  processor(platform).process(jobOf('verify-comment', targetId, attempt));

async function newAccount(platform: 'FACEBOOK' | 'INSTAGRAM') {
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
  return account.id;
}

/** Destino do Facebook (texto) reservado pelo dispatcher, pronto para o job `publish`. */
async function seedQueued(opts: { firstComment?: string | null; override?: string | null } = {}) {
  const post = await db.post.create({
    data: {
      locationId: ids.locationA1,
      caption: CAPTION,
      firstComment: opts.firstComment === undefined ? COMMENT : opts.firstComment,
      createdBy: userId,
    },
  });
  return db.postTarget.create({
    data: {
      postId: post.id,
      locationId: ids.locationA1,
      accountId: fbAccount,
      platform: 'FACEBOOK',
      format: 'TEXT',
      status: 'QUEUED',
      attempt: 1,
      runAt: ago(5 * SECOND),
      queuedAt: new Date(),
      firstCommentOverride: opts.override ?? null,
    },
  });
}

/** Destino já publicado com o comentário no estado pedido. */
async function seedComment(
  opts: {
    platform?: 'FACEBOOK' | 'INSTAGRAM';
    status?: PostCommentStatus;
    attempt?: number;
    autoRetries?: number;
    nextAttemptAt?: Date | null;
    leaseUntil?: Date | null;
    sendStartedAt?: Date | null;
  } = {},
) {
  const platform = opts.platform ?? 'FACEBOOK';
  const post = await db.post.create({
    data: { locationId: ids.locationA1, caption: CAPTION, firstComment: COMMENT, createdBy: userId },
  });
  const row = await db.postTarget.create({
    data: {
      postId: post.id,
      locationId: ids.locationA1,
      accountId: platform === 'FACEBOOK' ? fbAccount : igAccount,
      platform,
      format: platform === 'FACEBOOK' ? 'TEXT' : 'PHOTO',
      status: 'PUBLISHED',
      attempt: 1,
      runAt: ago(10 * MINUTE),
      publishedAt: ago(MINUTE),
      externalId: `post-${randomUUID()}`,
    },
  });
  await db.postComment.create({
    data: {
      targetId: row.id,
      locationId: ids.locationA1,
      platform,
      status: opts.status ?? 'PENDING',
      attempt: opts.attempt ?? 0,
      autoRetries: opts.autoRetries ?? 0,
      nextAttemptAt: opts.nextAttemptAt === undefined ? new Date() : opts.nextAttemptAt,
      leaseUntil: opts.leaseUntil ?? null,
      sendStartedAt: opts.sendStartedAt ?? null,
    },
  });
  return row;
}

/** O comentário saiu e a resposta se perdeu: `SENDING` com o prazo vencido e o envio iniciado. */
const seedUncertain = (sendStartedAt = ago(2 * MINUTE)) =>
  seedComment({ status: 'SENDING', attempt: 1, leaseUntil: ago(SECOND), sendStartedAt });

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  Object.assign(process.env, testEnv());
  // Outra instância tem a trava: o ciclo de fundo deste scheduler não despacha.
  await redis.set(LOCK_KEY, 'outra-instancia', 'PX', 600_000);
  scheduler = await createScheduler();
  worker = await createWorker();
  api = await createTestApi();
  queues = {
    FACEBOOK: worker.get<Queue<PostJob>>(getQueueToken(publishQueueName('FACEBOOK'))),
    INSTAGRAM: worker.get<Queue<PostJob>>(getQueueToken(publishQueueName('INSTAGRAM'))),
  };
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await queues.FACEBOOK.obliterate({ force: true });
  await queues.INSTAGRAM.obliterate({ force: true });
  // Comentários em aberto de testes anteriores ficam fora do alcance do dispatcher.
  await db.postComment.updateMany({
    where: { status: { in: ['PENDING', 'RETRYING', 'SENDING'] } },
    data: { status: 'FAILED', nextAttemptAt: null, leaseUntil: null },
  });
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  fbAccount = await newAccount('FACEBOOK');
  igAccount = await newAccount('INSTAGRAM');
  fb = worker.get(PublisherRegistry).get('FACEBOOK') as FakePublisher;
  ig = worker.get(PublisherRegistry).get('INSTAGRAM') as FakePublisher;
  fb.reset();
  ig.reset();
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await redis.del(LOCK_KEY);
  await api.close();
  await worker.close();
  await scheduler.close();
  await redis.quit();
  await db.$disconnect();
});

describe('[CMP-11.3] criação na transação do PUBLISHED e envio único', () => {
  it('[CMP-11.3] destino publicado com comentário cria PENDING e o worker envia uma vez', async () => {
    const row = await seedQueued();
    await processor('FACEBOOK').process(jobOf('publish', row.id, 1));
    expect((await target(row.id)).status).toBe('PUBLISHED');

    const done = await waitFor(
      () => comment(row.id),
      (c) => c?.status === 'PUBLISHED',
    );
    const posted = fb.posted.find((p) => p.targetId === row.id)!;
    expect(fb.comments).toHaveLength(1);
    expect(fb.comments[0]).toMatchObject({
      targetId: row.id,
      postExternalId: posted.externalId,
      text: COMMENT,
    });
    expect(done).toMatchObject({
      status: 'PUBLISHED',
      platform: 'FACEBOOK',
      attempt: 1,
      externalId: fb.comments[0]!.externalId,
      permalink: `https://social.invalid/comment/${fb.comments[0]!.externalId}`,
      leaseUntil: null,
      failureMessage: null,
    });
    expect(done!.sendStartedAt).toBeInstanceOf(Date);

    // O mesmo job de novo e um ciclo do dispatcher não comentam outra vez.
    await send(row.id, 1);
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(fb.comments).toHaveLength(1);
    expect((await target(row.id)).status).toBe('PUBLISHED');
  });

  it('[CMP-11.3] o ajuste do destino vale no lugar do comentário-base', async () => {
    const row = await seedQueued({ override: '  Comentário do destino  ' });
    await processor('FACEBOOK').process(jobOf('publish', row.id, 1));
    await waitFor(
      () => comment(row.id),
      (c) => c?.status === 'PUBLISHED',
    );
    expect(fb.comments.map((c) => c.text)).toEqual(['Comentário do destino']);
  });

  it('[CMP-11.3] sem comentário (ou só espaços) não cria nada', async () => {
    const none = await seedQueued({ firstComment: null });
    const blank = await seedQueued({ firstComment: '   ' });
    await processor('FACEBOOK').process(jobOf('publish', none.id, 1));
    await processor('FACEBOOK').process(jobOf('publish', blank.id, 1));
    expect((await target(none.id)).status).toBe('PUBLISHED');
    expect((await target(blank.id)).status).toBe('PUBLISHED');
    expect(await db.postComment.count({ where: { targetId: { in: [none.id, blank.id] } } })).toBe(0);
    expect(fb.calls.comment).toBe(0);
  });

  it('[CMP-11.3] destino do TikTok (ou YouTube) com comentário não cria nada', async () => {
    const grant = await db.socialGrant.create({
      data: {
        locationId: ids.locationA1,
        authProvider: 'TIKTOK',
        externalUserId: randomUUID(),
        status: 'ACTIVE',
        accessTokenEnc: 'cifrado',
        scopes: [],
        createdByUserId: userId,
      },
    });
    const account = await db.socialAccount.create({
      data: {
        locationId: ids.locationA1,
        grantId: grant.id,
        platform: 'TIKTOK',
        authProvider: 'TIKTOK',
        type: 'TIKTOK_PROFILE',
        externalId: randomUUID(),
        name: 'Perfil',
        status: 'ACTIVE',
        statusChangedAt: new Date(),
        connectedAt: new Date(),
      },
    });
    const post = await db.post.create({
      data: { locationId: ids.locationA1, caption: CAPTION, firstComment: COMMENT, createdBy: userId },
    });
    const row = await db.postTarget.create({
      data: {
        postId: post.id,
        locationId: ids.locationA1,
        accountId: account.id,
        platform: 'TIKTOK',
        format: 'VIDEO',
        status: 'PUBLISHED',
        firstCommentOverride: 'Comentário próprio',
      },
    });
    const created = await runInTenant({ agencyId: ids.agencyA, locationId: ids.locationA1 }, () =>
      worker
        .get(AppPrismaService)
        .tenantTransaction((tx) => worker.get(CommentService).createFor(tx, row.id)),
    );
    expect(created).toBe(false);
    expect(await comment(row.id)).toBeNull();
  });

  it('[CMP-11.6] Instagram publica sem link (a rede não devolve) e o destino segue PUBLISHED', async () => {
    const row = await seedComment({ platform: 'INSTAGRAM' });
    await send(row.id, 1, 'INSTAGRAM');
    expect(ig.comments).toHaveLength(1);
    expect(await comment(row.id)).toMatchObject({
      status: 'PUBLISHED',
      externalId: ig.comments[0]!.externalId,
      permalink: null,
    });
    expect((await target(row.id)).status).toBe('PUBLISHED');
  });
});

describe('[CMP-11.3] idempotência da reserva', () => {
  it('[CMP-11.3][CMP-NF6] job repetido depois de publicado não comenta de novo', async () => {
    const row = await seedComment();
    await send(row.id, 1);
    await send(row.id, 1);
    expect(fb.calls.comment).toBe(1);
    expect(await logs('post_comment.published')).toHaveLength(1);
  });

  it('[CMP-11.3][CMP-NF6] job com attempt antigo não faz nada', async () => {
    const row = await seedComment({
      status: 'RETRYING',
      attempt: 2,
      autoRetries: 2,
      nextAttemptAt: ago(SECOND),
    });
    await send(row.id, 1);
    await send(row.id, 2);
    expect(fb.calls.comment).toBe(0);
    expect(await comment(row.id)).toMatchObject({ status: 'RETRYING', attempt: 2 });
  });

  it('[CMP-NF6] dois workers no mesmo job ao mesmo tempo: um comentário', async () => {
    fb.latencyMs = 150;
    const row = await seedComment();
    await Promise.all([send(row.id, 1), send(row.id, 1)]);
    expect(fb.calls.comment).toBe(1);
    expect(fb.comments).toHaveLength(1);
    expect((await comment(row.id))!.status).toBe('PUBLISHED');
  });

  it('[CMP-11.3] horário da nova tentativa ainda longe: o job não reserva', async () => {
    const row = await seedComment({
      status: 'RETRYING',
      attempt: 1,
      autoRetries: 1,
      nextAttemptAt: new Date(Date.now() + 5 * MINUTE),
    });
    await send(row.id, 2);
    expect(fb.calls.comment).toBe(0);
    expect((await comment(row.id))!.status).toBe('RETRYING');
  });

  it('[CMP-NF6] o tenant do job limita o alcance: comentário de outra sub-conta fica intacto', async () => {
    const row = await seedComment();
    await processor('FACEBOOK').process(jobOf('comment', row.id, 1, ids.locationA2));
    expect(fb.calls.comment).toBe(0);
    expect((await comment(row.id))!.status).toBe('PENDING');
  });
});

describe('[CMP-11.4] novas tentativas e falhas', () => {
  it('[CMP-11.4] temporário antes do envio → RETRYING em 1, 2, 5, 10, 30 min; depois da 5ª, FAILED', async () => {
    const t0 = new Date('2026-12-14T12:00:00.000Z');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(t0);
    const row = await seedComment({ nextAttemptAt: new Date('2000-01-01T00:00:00Z') });
    const waits: number[] = [];
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      fb.willComment({ type: 'temporary', kind: 'SERVER_ERROR' });
      if (attempt > 1) {
        // O horário da nova tentativa chegou (o dispatcher manda o job com attempt + 1).
        await db.postComment.update({
          where: { targetId: row.id },
          data: { nextAttemptAt: new Date('2000-01-01T00:00:00Z') },
        });
      }
      await send(row.id, attempt);
      const now = (await comment(row.id))!;
      if (attempt <= 5) {
        expect(now).toMatchObject({ status: 'RETRYING', attempt, autoRetries: attempt, sendStartedAt: null });
        waits.push((now.nextAttemptAt!.getTime() - t0.getTime()) / MINUTE);
      } else {
        expect(now).toMatchObject({
          status: 'FAILED',
          failureMessage: POST_COMMENT_MESSAGES.PLATFORM_UNAVAILABLE,
          nextAttemptAt: null,
        });
      }
    }
    expect(waits).toEqual([...COMMENT_RETRY_DELAYS_MIN]);
    expect(fb.comments).toHaveLength(0);
    expect((await target(row.id)).status).toBe('PUBLISHED');
    const [failed] = await logs('post_comment.failed');
    expect(failed!.data).toMatchObject({
      targetId: row.id,
      platform: 'FACEBOOK',
      reason: 'PLATFORM_UNAVAILABLE',
    });
  });

  it('[CMP-11.4] recusa do conteúdo → FAILED com a mensagem, sem nova tentativa', async () => {
    fb.willComment({ type: 'reject' });
    const row = await seedComment();
    await send(row.id, 1);
    expect(await comment(row.id)).toMatchObject({
      status: 'FAILED',
      failureMessage: POST_COMMENT_MESSAGES.CONTENT_REJECTED,
      autoRetries: 0,
      nextAttemptAt: null,
    });
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await comment(row.id)).toMatchObject({ status: 'FAILED', attempt: 1 });
    expect(commentsOf(row.id)).toHaveLength(0);
    expect((await target(row.id)).status).toBe('PUBLISHED');
  });

  it('[CMP-11.4][CMP-11.5] falta de permissão → FAILED com "Reconecte", conta segue ACTIVE', async () => {
    fb.willComment({ type: 'permission' });
    const row = await seedComment();
    await send(row.id, 1);
    expect(await comment(row.id)).toMatchObject({
      status: 'FAILED',
      failureMessage: POST_COMMENT_MESSAGES.PERMISSION_MISSING,
      autoRetries: 0,
    });
    expect((await db.socialAccount.findUniqueOrThrow({ where: { id: fbAccount } })).status).toBe('ACTIVE');
    expect((await target(row.id)).status).toBe('PUBLISHED');
  });

  it('[CMP-11.4] token inválido → conta NEEDS_REAUTH e comentário FAILED; o destino segue PUBLISHED', async () => {
    fb.willComment({ type: 'auth', reason: 'TOKEN_REVOKED' });
    const row = await seedComment();
    await send(row.id, 1);
    expect(await comment(row.id)).toMatchObject({
      status: 'FAILED',
      failureMessage: POST_COMMENT_MESSAGES.NEEDS_REAUTH,
    });
    expect(await db.socialAccount.findUniqueOrThrow({ where: { id: fbAccount } })).toMatchObject({
      status: 'NEEDS_REAUTH',
      statusReason: 'TOKEN_REVOKED',
    });
    expect((await target(row.id)).status).toBe('PUBLISHED');
  });

  it('[CMP-11.4] conta já sem acesso → FAILED "precisa ser reconectada" sem chamar a rede', async () => {
    await db.socialAccount.update({ where: { id: fbAccount }, data: { status: 'NEEDS_REAUTH' } });
    const row = await seedComment();
    await send(row.id, 1);
    expect(fb.calls.comment).toBe(0);
    expect(await comment(row.id)).toMatchObject({
      status: 'FAILED',
      failureMessage: POST_COMMENT_MESSAGES.NEEDS_REAUTH,
    });
  });
});

describe('[CMP-11.4] verificação depois de queda', () => {
  it('[CMP-11.4][CMP-NF6] queda depois do envio → prazo vence, verificação acha e marca PUBLISHED sem repetir', async () => {
    fb.willComment({ type: 'temporary', kind: 'TIMEOUT', afterSend: true });
    const row = await seedComment();
    await send(row.id, 1);
    const uncertain = (await comment(row.id))!;
    expect(uncertain.status).toBe('SENDING');
    expect(uncertain.sendStartedAt).toBeInstanceOf(Date);

    // O dispatcher vê o prazo vencido e manda o verify-comment para o worker.
    await db.postComment.update({ where: { targetId: row.id }, data: { leaseUntil: ago(SECOND) } });
    await tick();
    const done = await waitFor(
      () => comment(row.id),
      (c) => c?.status === 'PUBLISHED',
    );
    expect(done).toMatchObject({ status: 'PUBLISHED', externalId: fb.comments[0]!.externalId });
    expect(fb.calls.verifyComment).toBe(1);
    expect(fb.calls.comment).toBe(1);
    expect(fb.comments).toHaveLength(1);
    expect((await target(row.id)).status).toBe('PUBLISHED');
  });

  it('[CMP-11.4] verificação não acha → nova tentativa (é seguro repetir), e sai uma vez', async () => {
    const row = await seedUncertain();
    await verify(row.id, 1);
    expect(await comment(row.id)).toMatchObject({ status: 'RETRYING', autoRetries: 1, sendStartedAt: null });
    expect(fb.calls.comment).toBe(0);

    await db.postComment.update({ where: { targetId: row.id }, data: { nextAttemptAt: ago(SECOND) } });
    await send(row.id, 2);
    expect(await comment(row.id)).toMatchObject({ status: 'PUBLISHED', attempt: 2 });
    expect(fb.comments).toHaveLength(1);
  });

  it('[CMP-11.4] verify sem send_started_at repete sem consultar a rede', async () => {
    const row = await seedComment({
      status: 'SENDING',
      attempt: 1,
      leaseUntil: ago(SECOND),
      sendStartedAt: null,
    });
    await verify(row.id, 1);
    expect(fb.calls.verifyComment).toBe(0);
    expect(await comment(row.id)).toMatchObject({ status: 'RETRYING', autoRetries: 1 });
  });

  it('[CMP-11.4] rede sem resposta na verificação reconsulta em 1 min, dentro dos 30 min', async () => {
    fb.willVerifyComment(new ProviderTemporaryError('TIMEOUT'));
    const row = await seedUncertain(ago(5 * MINUTE));
    const before = Date.now();
    await verify(row.id, 1);
    const now = (await comment(row.id))!;
    expect(now.status).toBe('SENDING');
    expect(now.leaseUntil!.getTime()).toBeGreaterThanOrEqual(before + MINUTE - SECOND);
    expect(now.leaseUntil!.getTime()).toBeLessThanOrEqual(Date.now() + MINUTE + SECOND);
  });

  it('[CMP-11.4] verificação sem resposta por 30 min → FAILED "confira na rede", sem repetir', async () => {
    fb.willVerifyComment(new ProviderTemporaryError('TIMEOUT'));
    const row = await seedUncertain(ago(31 * MINUTE));
    await verify(row.id, 1);
    expect(await comment(row.id)).toMatchObject({
      status: 'FAILED',
      failureMessage: POST_COMMENT_MESSAGES.UNCONFIRMED,
      leaseUntil: null,
    });
    expect(fb.calls.comment).toBe(0);
    expect((await target(row.id)).status).toBe('PUBLISHED');
  });

  it('[CMP-NF6] verify com prazo ainda valendo não faz nada (o worker segue com o envio)', async () => {
    const row = await seedComment({
      status: 'SENDING',
      attempt: 1,
      leaseUntil: new Date(Date.now() + MINUTE),
      sendStartedAt: ago(SECOND),
    });
    await verify(row.id, 1);
    expect(fb.calls.verifyComment).toBe(0);
    expect((await comment(row.id))!.status).toBe('SENDING');
  });
});

describe('[CMP-NF6] dispatcher', () => {
  it('[CMP-11.3][CMP-NF6] Redis limpo com comentário PENDING: o dispatcher reenfileira e sai uma vez', async () => {
    const row = await seedComment({ nextAttemptAt: ago(5 * MINUTE) });
    await tick();
    expect(await queues.FACEBOOK.getJob(commentJobId(row.id, 1))).toBeTruthy();
    await waitFor(
      () => comment(row.id),
      (c) => c?.status === 'PUBLISHED',
    );
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(fb.comments).toHaveLength(1);
  });

  it('[CMP-11.4] RETRYING vencido é reenviado pelo dispatcher com o attempt seguinte', async () => {
    const row = await seedComment({
      status: 'RETRYING',
      attempt: 1,
      autoRetries: 1,
      nextAttemptAt: ago(SECOND),
    });
    await tick();
    const done = await waitFor(
      () => comment(row.id),
      (c) => c?.status === 'PUBLISHED',
    );
    expect(done).toMatchObject({ attempt: 2 });
    expect(fb.comments).toHaveLength(1);
  });

  it('[CMP-NF6] ciclos seguidos não duplicam o job do comentário', async () => {
    await queues.FACEBOOK.pause();
    try {
      const row = await seedComment();
      await tick();
      await tick();
      const jobs = await queues.FACEBOOK.getJobs(['waiting', 'delayed', 'prioritized']);
      expect(jobs.filter((j) => j.data.targetId === row.id)).toHaveLength(1);
    } finally {
      await queues.FACEBOOK.resume();
    }
  });
});

describe('[CMP-11.4][CMP-11.6] PostDetail', () => {
  it('[CMP-11.4][CMP-11.6] mostra status, link e motivo do comentário de cada destino', async () => {
    const ok = await seedComment();
    await send(ok.id, 1);
    fb.willComment({ type: 'reject' });
    const bad = await seedComment();
    await send(bad.id, 1);

    await db.locationUser.updateMany({
      where: { userId, locationId: ids.locationA1 },
      data: { role: 'VIEWER' },
    });
    const token = new JwtService().sign(
      { sub: userId, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
      { secret: TEST_JWT_SECRET, expiresIn: 900 },
    );
    const detail = async (postId: string) => {
      const res = await request(api.getHttpServer())
        .get(`/api/v1/locations/${ids.locationA1}/posts/${postId}`)
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      return (res.body as PostDetail).targets[0]!.comment;
    };
    expect(await detail(ok.postId)).toEqual({
      status: 'PUBLISHED',
      permalink: `https://social.invalid/comment/${fb.comments[0]!.externalId}`,
      failureMessage: null,
    });
    expect(await detail(bad.postId)).toEqual({
      status: 'FAILED',
      permalink: null,
      failureMessage: POST_COMMENT_MESSAGES.CONTENT_REJECTED,
    });
  });
});

describe('[CMP-11.7][CMP-NF6] texto fora de logs, auditoria e payloads', () => {
  it('[CMP-11.7] auditoria de sistema publicada e falha, com ids, rede e motivo, sem o texto', async () => {
    const ok = await seedComment();
    await send(ok.id, 1);
    fb.willComment({ type: 'permission' });
    const bad = await seedComment();
    await send(bad.id, 1);

    const [published] = await logs('post_comment.published');
    expect(published).toMatchObject({
      userId: null,
      locationId: ids.locationA1,
      entity: 'post_comment',
      entityId: ok.id,
      data: { targetId: ok.id, platform: 'FACEBOOK', attempt: 1 },
    });
    const [failed] = await logs('post_comment.failed');
    expect(failed).toMatchObject({
      entity: 'post_comment',
      entityId: bad.id,
      data: { targetId: bad.id, platform: 'FACEBOOK', reason: 'PERMISSION_MISSING' },
    });
    for (const log of [published, failed]) {
      expect(JSON.stringify(log!.data)).not.toContain('secreto');
      expect(JSON.stringify(log!.data)).not.toContain('token');
    }
  });

  it('[CMP-NF6] logs e payloads dos jobs só com ids: o texto não aparece', async () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        lines.push(JSON.stringify(args));
      });
    }
    await queues.FACEBOOK.pause();
    try {
      // Fluxo completo até o job na fila: publicação + kick.
      const row = await seedQueued();
      await processor('FACEBOOK').process(jobOf('publish', row.id, 1));
      const [job] = (await queues.FACEBOOK.getJobs(['waiting', 'prioritized'])).filter(
        (j) => j.data.targetId === row.id,
      );
      expect(job!.name).toBe('comment');
      expect(job!.id).toBe(commentJobId(row.id, 1));
      expect(Object.keys(job!.data).sort()).toEqual(['agencyId', 'attempt', 'locationId', 'targetId']);
      expect(JSON.stringify(job!.data)).not.toContain('secreto');
    } finally {
      await queues.FACEBOOK.resume();
    }

    // Sucesso, nova tentativa, incerteza e falha passam pelos logs.
    const a = await seedComment();
    await send(a.id, 1);
    fb.willComment({ type: 'temporary', kind: 'SERVER_ERROR' });
    const b = await seedComment();
    await send(b.id, 1);
    fb.willComment({ type: 'temporary', kind: 'TIMEOUT', afterSend: true });
    const c = await seedComment();
    await send(c.id, 1);
    fb.willComment({ type: 'reject' });
    const d = await seedComment();
    await send(d.id, 1);

    expect(lines.some((l) => l.includes('comment_'))).toBe(true);
    for (const line of lines) {
      expect(line).not.toContain('secreto');
      expect(line).not.toContain('token-da-pagina');
    }
  });
});
