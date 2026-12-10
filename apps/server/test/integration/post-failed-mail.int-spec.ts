/**
 * E-mail de falha (spec 02, tarefa 10, Regra 10), com Postgres, RLS e Redis reais e o publisher
 * falso: trava de 1 h por post, job com 60 s de atraso, destinatários e conteúdo.
 */
import { randomUUID } from 'node:crypto';
import { POST_FAILURE_MESSAGES } from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplicationContext } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import Redis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createWorker } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { MailAdapter, type MailMessage } from '../../src/integrations/mail/mail.adapter';
import { FakePublisher } from '../../src/integrations/social/publishers/fake.publisher';
import { PublisherRegistry } from '../../src/integrations/social/publishers/publisher-registry';
import { postFailedLockKey } from '../../src/modules/posts/post-failed-mail';
import type { PostJob } from '../../src/modules/posts/publish-queue';
import { FacebookPublishProcessor } from '../../src/modules/posts/publish.processor';
import {
  MAIL_QUEUE,
  type MailJob,
  MailQueue,
  POST_FAILED_DELAY_MS,
  POST_FAILED_JOB,
  type PostFailedJob,
} from '../../src/modules/users/mail-queue';
import { MailProcessor } from '../../src/modules/users/mail.processor';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

let worker: INestApplicationContext;
let db: PrismaClient;
let redis: Redis;
let mailQueue: Queue<MailJob>;
let ids: TenantFixture;
let authorId: string;
let grantId: string;
let fake: FakePublisher;
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });

const CAPTION = 'Legenda secreta do post';
const REJECT = { type: 'reject', kind: 'CONTENT', messageKey: 'CAPTION_REJECTED' } as const;

const runJob = (name: string, data: Record<string, unknown>) =>
  worker.get(FacebookPublishProcessor).process({
    id: randomUUID(),
    name,
    data: { agencyId: ids.agencyA, locationId: ids.locationA1, ...data },
  } as Job<PostJob>);
const publish = (targetId: string) => runJob('publish', { targetId, attempt: 1 });

async function seedAccount(name: string) {
  const account = await db.socialAccount.create({
    data: {
      locationId: ids.locationA1,
      grantId,
      platform: 'FACEBOOK',
      authProvider: 'META_FACEBOOK',
      type: 'FACEBOOK_PAGE',
      externalId: `pagina-${randomUUID()}`,
      name,
      accessTokenEnc: cipher.encrypt('token-da-pagina'),
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return account.id;
}

/** Post com um destino do Facebook (texto) já reservado (`QUEUED`, tentativa 1) por conta. */
async function seedPost(accounts: number) {
  const post = await db.post.create({
    data: { locationId: ids.locationA1, caption: CAPTION, createdBy: authorId },
  });
  const targets = [];
  for (let i = 0; i < accounts; i += 1) {
    const accountId = await seedAccount(`Página ${i + 1}`);
    targets.push(
      await db.postTarget.create({
        data: {
          postId: post.id,
          locationId: ids.locationA1,
          accountId,
          platform: 'FACEBOOK',
          format: 'TEXT',
          status: 'QUEUED',
          attempt: 1,
          runAt: new Date(Date.now() - 5_000),
          queuedAt: new Date(),
        },
      }),
    );
  }
  return { postId: post.id, targets };
}

const mailJobs = async (postId: string) =>
  (await mailQueue.getDelayed()).filter(
    (j) => j.name === POST_FAILED_JOB && (j.data as PostFailedJob).postId === postId,
  );

/** Roda o job do e-mail como o worker faria (contexto do tenant do payload) e devolve o que saiu. */
async function deliver(job: Job<MailJob>): Promise<MailMessage[]> {
  const sent: MailMessage[] = [];
  vi.spyOn(worker.get(MailAdapter), 'send').mockImplementation(async (m) => void sent.push(m));
  await worker.get(MailProcessor).process(job);
  return sent;
}

async function addUser(
  name: string,
  opts: {
    role?: 'MANAGER' | 'EDITOR' | 'VIEWER';
    agencyRole?: 'OWNER' | 'ADMIN' | 'MEMBER';
    active?: boolean;
  },
) {
  const user = await db.user.create({
    data: {
      agencyId: ids.agencyA,
      name,
      email: `${randomUUID().slice(0, 8)}@teste.local`,
      agencyRole: opts.agencyRole ?? 'MEMBER',
      active: opts.active ?? true,
      passwordHash: 'hash',
    },
  });
  if (opts.role) {
    await db.locationUser.create({
      data: { locationId: ids.locationA1, userId: user.id, agencyId: ids.agencyA, role: opts.role },
    });
  }
  return user;
}

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  Object.assign(process.env, testEnv());
  worker = await createWorker();
  mailQueue = worker.get<Queue<MailJob>>(getQueueToken(MAIL_QUEUE));
});

beforeEach(async () => {
  vi.restoreAllMocks();
  ids = await seedTenants(db);
  // O autor é o EDITOR da fixture: recebe por ser o autor.
  authorId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  const grant = await db.socialGrant.create({
    data: {
      locationId: ids.locationA1,
      authProvider: 'META_FACEBOOK',
      externalUserId: `pessoa-${randomUUID()}`,
      status: 'ACTIVE',
      accessTokenEnc: cipher.encrypt('token-do-grant'),
      scopes: ['escopo'],
      createdByUserId: authorId,
    },
  });
  grantId = grant.id;
  fake = worker.get(PublisherRegistry).get('FACEBOOK') as FakePublisher;
  fake.reset();
});

afterAll(async () => {
  await worker.close();
  await redis.quit();
  await db.$disconnect();
});

describe('[AGE-08.6] um e-mail por post por hora', () => {
  it('[AGE-08.6] dois destinos falhando no mesmo minuto → um e-mail com os dois', async () => {
    const { postId, targets } = await seedPost(2);
    fake.will(REJECT, REJECT);
    await publish(targets[0]!.id);
    await publish(targets[1]!.id);

    const jobs = await mailJobs(postId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.opts.delay).toBe(POST_FAILED_DELAY_MS);
    expect(jobs[0]!.data).toEqual({ agencyId: ids.agencyA, locationId: ids.locationA1, postId });

    const sent = await deliver(jobs[0]!);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('Facebook · Página 1');
    expect(sent[0]!.text).toContain('Facebook · Página 2');
    expect(sent[0]!.text).toContain(POST_FAILURE_MESSAGES.CAPTION_REJECTED);
    expect(sent[0]!.text).toContain(`/l/${ids.locationA1}/posts/${postId}`);
    expect(sent[0]!.subject).toContain('Clínica A1');
  });

  it('[AGE-08.6] nova falha 10 min depois → sem e-mail; depois de 1 h → novo e-mail', async () => {
    const { postId, targets } = await seedPost(3);
    fake.will(REJECT, REJECT, REJECT);
    await publish(targets[0]!.id);
    expect(await mailJobs(postId)).toHaveLength(1);
    const ttl = await redis.ttl(postFailedLockKey(postId));
    expect(ttl).toBeGreaterThan(3_590);
    expect(ttl).toBeLessThanOrEqual(3_600);

    // Ainda dentro da hora (a trava vale 1 h): a nova falha não gera outro e-mail.
    await publish(targets[1]!.id);
    expect(await mailJobs(postId)).toHaveLength(1);

    // Passada a hora, a trava expira e a próxima falha volta a avisar.
    await redis.pexpire(postFailedLockKey(postId), 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await publish(targets[2]!.id);
    expect(await mailJobs(postId)).toHaveLength(2);
  });

  it('[AGE-08.6] falha na preparação também avisa', async () => {
    const post = await db.post.create({
      data: { locationId: ids.locationA1, caption: CAPTION, createdBy: authorId },
    });
    const row = await db.postTarget.create({
      data: {
        postId: post.id,
        locationId: ids.locationA1,
        accountId: await seedAccount('Página da clínica'),
        platform: 'FACEBOOK',
        format: 'TEXT',
        status: 'SCHEDULED',
        runAt: new Date(Date.now() + 8 * 60_000),
      },
    });
    fake.willPrepare({ type: 'reject', kind: 'CONTENT', messageKey: 'CONTENT_REJECTED' });
    await runJob('prepare', { targetId: row.id, version: 1 });
    expect(await db.postTarget.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
      status: 'FAILED',
    });
    expect(await mailJobs(post.id)).toHaveLength(1);
  });

  it('[AGE-08.6] fila e envio direto falhando: solta a trava para a próxima falha avisar', async () => {
    vi.spyOn(worker.get(MailQueue), 'enqueuePostFailed').mockRejectedValue(new Error('fila fora'));
    vi.spyOn(worker.get(MailAdapter), 'send').mockRejectedValue(new Error('smtp fora'));
    const { postId, targets } = await seedPost(1);
    fake.will(REJECT);
    await publish(targets[0]!.id);
    expect(await db.postTarget.findUniqueOrThrow({ where: { id: targets[0]!.id } })).toMatchObject({
      status: 'FAILED',
    });
    expect(await redis.exists(postFailedLockKey(postId))).toBe(0);
  });

  it('[AGE-08.6] destino que não falhou (publicado) não gera e-mail', async () => {
    const { postId, targets } = await seedPost(1);
    await publish(targets[0]!.id);
    expect(await mailJobs(postId)).toHaveLength(0);
    expect(await redis.exists(postFailedLockKey(postId))).toBe(0);
  });
});

describe('[AGE-08.6] destinatários e conteúdo', () => {
  async function failOne() {
    const { postId, targets } = await seedPost(1);
    fake.will(REJECT);
    await publish(targets[0]!.id);
    const [job] = await mailJobs(postId);
    return deliver(job!);
  }

  it('[AGE-08.6] autor e MANAGERs recebem; VIEWER, EDITOR não autor, inativos e outra sub-conta não', async () => {
    const manager = await addUser('Gerente', { role: 'MANAGER' });
    await addUser('Gerente inativo', { role: 'MANAGER', active: false });
    await addUser('Leitor', { role: 'VIEWER' });
    await addUser('Redator', { role: 'EDITOR' });
    const other = await addUser('Gerente de outra', {});
    await db.locationUser.create({
      data: { locationId: ids.locationA2, userId: other.id, agencyId: ids.agencyA, role: 'MANAGER' },
    });
    const author = await db.user.findUniqueOrThrow({ where: { id: authorId } });

    const sent = await failOne();
    expect(sent.map((m) => m.to).sort()).toEqual([author.email, manager.email].sort());
  });

  it('[AGE-08.6] autor inativo não recebe', async () => {
    await db.user.update({ where: { id: authorId }, data: { active: false } });
    const manager = await addUser('Gerente', { role: 'MANAGER' });
    const sent = await failOne();
    expect(sent.map((m) => m.to)).toEqual([manager.email]);
  });

  it('[AGE-08.6] autor que perdeu o acesso à sub-conta não recebe', async () => {
    await db.locationUser.deleteMany({ where: { userId: authorId } });
    const sent = await failOne();
    expect(sent).toHaveLength(0);
  });

  it('[AGE-08.6] [AGE-NF6] e-mail sem legenda nem dado de acesso; payload só com ids', async () => {
    const sent = await failOne();
    expect(sent).toHaveLength(1);
    const body = `${sent[0]!.subject}\n${sent[0]!.text}\n${sent[0]!.html}`;
    expect(body).not.toContain(CAPTION);
    expect(body).not.toContain('token');
    expect(body).not.toMatch(/https?:\/\/[^\s"]*\.(fbcdn|cdninstagram)/);
  });

  it('[AGE-08.6] nova tentativa antes do envio: destino sem falha não manda e-mail', async () => {
    const { postId, targets } = await seedPost(1);
    fake.will(REJECT);
    await publish(targets[0]!.id);
    const [job] = await mailJobs(postId);
    await db.postTarget.update({ where: { id: targets[0]!.id }, data: { status: 'SCHEDULED' } });
    expect(await deliver(job!)).toHaveLength(0);
  });
});
