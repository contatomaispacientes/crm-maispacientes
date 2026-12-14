/**
 * Schema da spec 03 (data-model.md, "Tabelas da spec 03"): `post_comments` isolada por RLS e
 * presa ao destino da mesma sub-conta, limites das colunas novas, busca trigram e o que o
 * crm_system consegue ler.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { AppPrismaService } from '../../src/prisma/app-prisma.service';
import { rawClient, seedTenants, superClient, type TenantFixture } from '../db';

interface Scope {
  agencyId: string;
  locationId: string;
  userId: string;
  accountId: string;
  postId: string;
  /** Destino com comentário. */
  targetId: string;
  /** Destino sem comentário, para inserir um. */
  freeTargetId: string;
}

let su: PrismaClient;
let system: PrismaClient;
let app: AppPrismaService;
let t: TenantFixture;
let a1: Scope;
let a2: Scope;
let b1: Scope;

const CHECK = /check constraint/i;

const accountData = (locationId: string) => ({
  locationId,
  platform: 'INSTAGRAM' as const,
  authProvider: 'META_FACEBOOK' as const,
  type: 'INSTAGRAM_BUSINESS' as const,
  externalId: randomUUID(),
  name: 'Clínica',
  status: 'ACTIVE' as const,
  statusChangedAt: new Date(),
  connectedAt: new Date(),
});

const commentData = (s: Pick<Scope, 'locationId'>, targetId: string) => ({
  targetId,
  locationId: s.locationId,
  platform: 'INSTAGRAM' as const,
});

async function seedScope(agencyId: string, locationId: string): Promise<Scope> {
  const { id: userId } = await su.user.findFirstOrThrow({ where: { agencyId } });
  const { id: accountId } = await su.socialAccount.create({ data: accountData(locationId) });
  const { id: otherAccountId } = await su.socialAccount.create({ data: accountData(locationId) });
  const { id: postId } = await su.post.create({
    data: { locationId, caption: 'Legenda', firstComment: '#saude', createdBy: userId },
  });
  const target = (account: string) =>
    su.postTarget.create({
      data: {
        postId,
        locationId,
        accountId: account,
        platform: 'INSTAGRAM',
        format: 'PHOTO',
        status: 'PUBLISHED',
      },
    });
  const { id: targetId } = await target(accountId);
  const { id: freeTargetId } = await target(otherAccountId);
  await su.postComment.create({ data: commentData({ locationId }, targetId) });
  return { agencyId, locationId, userId, accountId, postId, targetId, freeTargetId };
}

const inside = <T>(s: Scope, fn: () => Promise<T>) =>
  runInTenant({ agencyId: s.agencyId, locationId: s.locationId }, fn);

beforeAll(async () => {
  su = superClient();
  system = rawClient(inject('systemDatabaseUrl'));
  app = new AppPrismaService({ DATABASE_URL: inject('databaseUrl') });
  t = await seedTenants(su);
  a1 = await seedScope(t.agencyA, t.locationA1);
  a2 = await seedScope(t.agencyA, t.locationA2);
  b1 = await seedScope(t.agencyB, t.locationB1);
});

afterAll(async () => {
  await app.onModuleDestroy();
  await Promise.all([su.$disconnect(), system.$disconnect()]);
});

describe('[CMP-NF4] RLS de post_comments', () => {
  const seen = async () => (await app.db.postComment.findMany()).map((r) => r.locationId);

  it('[CMP-NF4] a sub-conta A1 lê só os comentários dela', async () => {
    expect(new Set(await inside(a1, seen))).toEqual(new Set([a1.locationId]));
  });

  it('[CMP-NF4] sem contexto, nenhuma linha', async () => {
    expect(await seen()).toEqual([]);
  });

  it('[CMP-NF4] A1 não insere comentário em A2 nem em B1', async () => {
    for (const other of [a2, b1]) {
      await expect(
        inside(a1, async () => app.db.postComment.create({ data: commentData(other, other.freeTargetId) })),
      ).rejects.toThrow(/row-level security/i);
    }
  });

  it('[CMP-NF4] A1 não altera nem apaga comentário de outra sub-conta', async () => {
    const counts = await inside(a1, async () => [
      await app.db.postComment.updateMany({ where: { targetId: a2.targetId }, data: { status: 'FAILED' } }),
      await app.db.postComment.deleteMany({ where: { targetId: b1.targetId } }),
    ]);
    expect(counts.map((r) => r.count)).toEqual([0, 0]);
  });

  it('[CMP-NF4] A1 insere e lê comentário do próprio destino', async () => {
    const created = await inside(a1, async () => {
      await app.db.postComment.create({ data: commentData(a1, a1.freeTargetId) });
      return app.db.postComment.findUniqueOrThrow({ where: { targetId: a1.freeTargetId } });
    });
    expect(created).toMatchObject({ status: 'PENDING', attempt: 0, autoRetries: 0 });
    await su.postComment.delete({ where: { targetId: a1.freeTargetId } });
  });
});

describe('[CMP-11.3] comentário preso ao destino da mesma sub-conta', () => {
  it('[CMP-11.3] destino de outra sub-conta é recusado pela FK composta, mesmo sem RLS', async () => {
    await expect(su.postComment.create({ data: commentData(a1, a2.freeTargetId) })).rejects.toThrow(
      /foreign key/i,
    );
  });

  it('[CMP-11.3] um comentário por destino', async () => {
    await expect(su.postComment.create({ data: commentData(a1, a1.targetId) })).rejects.toThrow(
      /unique constraint/i,
    );
  });

  it('[CMP-11.3] só Instagram e Facebook', async () => {
    await expect(
      su.postComment.create({ data: { ...commentData(a1, a1.freeTargetId), platform: 'TIKTOK' } }),
    ).rejects.toThrow(CHECK);
    await su.postComment.create({ data: { ...commentData(a1, a1.freeTargetId), platform: 'FACEBOOK' } });
    await su.postComment.delete({ where: { targetId: a1.freeTargetId } });
  });

  it('[CMP-11.3] novas tentativas automáticas de 0 a 5; tentativa não negativa', async () => {
    const update = (data: { autoRetries?: number; attempt?: number }) =>
      su.postComment.update({ where: { targetId: a1.targetId }, data });
    await expect(update({ autoRetries: 6 })).rejects.toThrow(CHECK);
    await expect(update({ attempt: -1 })).rejects.toThrow(CHECK);
    await update({ autoRetries: 5 });
    await update({ autoRetries: 0 });
  });

  it('[CMP-11.3] apagar o destino leva o comentário', async () => {
    const { id: accountId } = await su.socialAccount.create({ data: accountData(a1.locationId) });
    const target = await su.postTarget.create({
      data: {
        postId: a1.postId,
        locationId: a1.locationId,
        accountId,
        platform: 'INSTAGRAM',
        format: 'PHOTO',
      },
    });
    await su.postComment.create({ data: commentData(a1, target.id) });
    await su.postTarget.delete({ where: { id: target.id } });
    expect(await su.postComment.count({ where: { targetId: target.id } })).toBe(0);
  });
});

describe('[CMP-11.1] colunas novas de posts e destinos', () => {
  it('[CMP-11.1] primeiro comentário e ajuste por rede até 8.000 caracteres', async () => {
    const post = (firstComment: string) =>
      su.post.create({
        data: { locationId: a1.locationId, caption: '', firstComment, createdBy: a1.userId },
      });
    await post('a'.repeat(8000));
    await expect(post('a'.repeat(8001))).rejects.toThrow(CHECK);

    const override = (text: string) =>
      su.postTarget.update({ where: { id: a1.targetId }, data: { firstCommentOverride: text } });
    await override('a'.repeat(8000));
    await expect(override('a'.repeat(8001))).rejects.toThrow(CHECK);
  });

  it('[CMP-08.1] post novo nasce sem dia pretendido e com search_text vazio', async () => {
    const post = await su.post.create({
      data: { locationId: a1.locationId, caption: 'Olá', createdBy: a1.userId },
    });
    expect(post).toMatchObject({ plannedAt: null, searchText: '', firstComment: null });
  });
});

describe('[CMP-03.2] busca por trecho usa o índice trigram', () => {
  it('[CMP-03.2] LIKE com % dos dois lados usa posts_search_text_trgm_idx', async () => {
    const plan = await su.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
      return tx.$queryRaw<{ 'QUERY PLAN': string }[]>`
        EXPLAIN SELECT id FROM posts WHERE search_text LIKE ${'%promocao%'}`;
    });
    expect(plan.map((row) => row['QUERY PLAN']).join('\n')).toContain('posts_search_text_trgm_idx');
  });
});

describe('[CMP-NF6] crm_system lê só o que o dispatcher do comentário usa', () => {
  const PERMISSION_DENIED = /permission denied/i;

  it('[CMP-NF6] lê ids, rede, estado e horários de todas as sub-contas', async () => {
    const rows = await system.$queryRaw<{ location_id: string }[]>`
      SELECT target_id, location_id::text, platform, status, next_attempt_at, lease_until
        FROM post_comments`;
    expect(rows.map((r) => r.location_id)).toEqual(
      expect.arrayContaining([a1.locationId, a2.locationId, b1.locationId]),
    );
  });

  type Attempt = (db: PrismaClient) => Promise<unknown>;
  const denied: [string, Attempt][] = [
    ['comentário-base do post', (db) => db.$queryRaw`SELECT first_comment FROM posts`],
    ['texto de busca', (db) => db.$queryRaw`SELECT search_text FROM posts`],
    ['dia pretendido', (db) => db.$queryRaw`SELECT planned_at FROM posts`],
    ['comentário do destino', (db) => db.$queryRaw`SELECT first_comment_override FROM post_targets`],
    ['SELECT * dos comentários', (db) => db.$queryRaw`SELECT * FROM post_comments`],
    [
      'link e motivo do comentário',
      (db) => db.$queryRaw`SELECT permalink, failure_message FROM post_comments`,
    ],
    ['escrita', (db) => db.$executeRaw`UPDATE post_comments SET status = 'FAILED'`],
  ];

  it.each(denied)('[CMP-NF6] %s é negado', async (_name, attempt) => {
    await expect(attempt(system)).rejects.toThrow(PERMISSION_DENIED);
  });
});
