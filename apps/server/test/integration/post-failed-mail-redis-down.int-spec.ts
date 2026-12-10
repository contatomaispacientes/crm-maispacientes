/**
 * E-mail de falha com o Redis fora (spec 02, Regra 10): sem trava e sem fila, o aviso sai na hora
 * (melhor repetir que não avisar). Redis próprio deste arquivo, para derrubá-lo sem afetar os outros.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import type { Job } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createWorker } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { MailAdapter, type MailMessage } from '../../src/integrations/mail/mail.adapter';
import { FakePublisher } from '../../src/integrations/social/publishers/fake.publisher';
import { PublisherRegistry } from '../../src/integrations/social/publishers/publisher-registry';
import type { PostJob } from '../../src/modules/posts/publish-queue';
import { FacebookPublishProcessor } from '../../src/modules/posts/publish.processor';
import { seedTenants, superClient } from '../db';
import { TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

let redis: StartedRedisContainer;
let worker: INestApplicationContext;
let db: PrismaClient;
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });

beforeAll(async () => {
  db = superClient();
  redis = await new RedisContainer('redis:7-alpine').start();
  Object.assign(process.env, testEnv({ REDIS_URL: redis.getConnectionUrl() }));
  worker = await createWorker();
});

afterAll(async () => {
  // Com o Redis fora, os consumidores do BullMQ esperam uma reconexão que não vem: o fechamento
  // tem prazo aqui (o processo do teste é descartado em seguida).
  await Promise.race([
    worker.close().catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 10_000).unref()),
  ]);
  await db.$disconnect();
}, 30_000);

describe('[AGE-08.6] e-mail de falha com o Redis fora', () => {
  it('[AGE-08.6] Redis parado: o e-mail sai na hora, sem a trava', async () => {
    const ids = await seedTenants(db);
    const userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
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
    const post = await db.post.create({
      data: { locationId: ids.locationA1, caption: 'Legenda', createdBy: userId },
    });
    const target = await db.postTarget.create({
      data: {
        postId: post.id,
        locationId: ids.locationA1,
        accountId: account.id,
        platform: 'FACEBOOK',
        format: 'TEXT',
        status: 'QUEUED',
        attempt: 1,
        runAt: new Date(Date.now() - 5_000),
        queuedAt: new Date(),
      },
    });
    const fake = worker.get(PublisherRegistry).get('FACEBOOK') as FakePublisher;
    fake.reset();
    fake.will({ type: 'reject', kind: 'CONTENT', messageKey: 'CAPTION_REJECTED' });
    const sent: MailMessage[] = [];
    vi.spyOn(worker.get(MailAdapter), 'send').mockImplementation(async (m) => void sent.push(m));

    await redis.stop();
    await worker.get(FacebookPublishProcessor).process({
      id: randomUUID(),
      name: 'publish',
      data: { agencyId: ids.agencyA, locationId: ids.locationA1, targetId: target.id, attempt: 1 },
    } as Job<PostJob>);

    expect(await db.postTarget.findUniqueOrThrow({ where: { id: target.id } })).toMatchObject({
      status: 'FAILED',
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain(`/l/${ids.locationA1}/posts/${post.id}`);
  });
});
