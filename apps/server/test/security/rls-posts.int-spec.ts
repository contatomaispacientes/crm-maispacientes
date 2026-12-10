/**
 * Tabelas da spec 02 (data-model.md): isolamento por RLS, referências que não cruzam sub-contas,
 * o gatilho que deriva status e horário do post e o que o crm_system consegue ler.
 */
import { randomUUID } from 'node:crypto';
import { aggregatePostStatus, POST_TARGET_STATUSES, type PostTargetStatus } from '@crmsociais/shared';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { AppPrismaService } from '../../src/prisma/app-prisma.service';
import { rawClient, seedTenants, superClient, type TenantFixture } from '../db';

interface Scope {
  agencyId: string;
  locationId: string;
  userId: string;
  assetId: string;
  /** Três contas: o destino é único por (post, conta). */
  accountIds: string[];
  postId: string;
  targetId: string;
}

let su: PrismaClient;
let system: PrismaClient;
let app: AppPrismaService;
let t: TenantFixture;
let a1: Scope;
let a2: Scope;
let b1: Scope;

const accountData = (locationId: string) => ({
  locationId,
  platform: 'TIKTOK' as const,
  authProvider: 'TIKTOK' as const,
  type: 'TIKTOK_PROFILE' as const,
  externalId: randomUUID(),
  name: 'Perfil',
  status: 'ACTIVE' as const,
  statusChangedAt: new Date(),
  connectedAt: new Date(),
});

const postData = (s: Pick<Scope, 'locationId' | 'userId'>) => ({
  locationId: s.locationId,
  caption: 'Legenda',
  createdBy: s.userId,
});

const targetData = (s: Pick<Scope, 'locationId'>, postId: string, accountId: string) => ({
  postId,
  locationId: s.locationId,
  accountId,
  platform: 'TIKTOK' as const,
  format: 'VIDEO' as const,
});

/** Contas, um post com mídia e um destino numa sub-conta, criados como superusuário. */
async function seedScope(agencyId: string, locationId: string, assetId: string): Promise<Scope> {
  const { id: userId } = await su.user.findFirstOrThrow({ where: { agencyId } });
  const accountIds: string[] = [];
  for (let i = 0; i < 3; i++) {
    accountIds.push((await su.socialAccount.create({ data: accountData(locationId) })).id);
  }
  const base = { agencyId, locationId, userId };
  const { id: postId } = await su.post.create({ data: postData(base) });
  await su.postMedia.create({ data: { postId, locationId, assetId, position: 0 } });
  const { id: targetId } = await su.postTarget.create({
    data: targetData(base, postId, accountIds[0] as string),
  });
  return { ...base, assetId, accountIds, postId, targetId };
}

const inside = <T>(s: Scope, fn: () => Promise<T>) =>
  runInTenant({ agencyId: s.agencyId, locationId: s.locationId }, fn);

beforeAll(async () => {
  su = superClient();
  system = rawClient(inject('systemDatabaseUrl'));
  app = new AppPrismaService({ DATABASE_URL: inject('databaseUrl') });
  t = await seedTenants(su);
  a1 = await seedScope(t.agencyA, t.locationA1, t.assetA1);
  a2 = await seedScope(t.agencyA, t.locationA2, t.assetA2);
  b1 = await seedScope(t.agencyB, t.locationB1, t.assetB1);
});

afterAll(async () => {
  await app.onModuleDestroy();
  await Promise.all([su.$disconnect(), system.$disconnect()]);
});

describe('[AGE-NF7] RLS das tabelas do motor', () => {
  const locations = async () => ({
    posts: (await app.db.post.findMany()).map((r) => r.locationId),
    media: (await app.db.postMedia.findMany()).map((r) => r.locationId),
    targets: (await app.db.postTarget.findMany()).map((r) => r.locationId),
  });

  it('[AGE-NF7] a sub-conta A1 lê só o que é dela', async () => {
    const seen = await inside(a1, locations);
    expect(new Set(seen.posts)).toEqual(new Set([a1.locationId]));
    expect(new Set(seen.media)).toEqual(new Set([a1.locationId]));
    expect(new Set(seen.targets)).toEqual(new Set([a1.locationId]));
  });

  it('[AGE-NF7] sem contexto, nenhuma linha das três tabelas', async () => {
    expect(await locations()).toEqual({ posts: [], media: [], targets: [] });
  });

  it.each<[string, (s: Scope) => PromiseLike<unknown>]>([
    ['post', (s) => app.db.post.create({ data: postData(s) })],
    [
      'mídia',
      (s) =>
        app.db.postMedia.create({
          data: { postId: s.postId, locationId: s.locationId, assetId: s.assetId, position: 5 },
        }),
    ],
    [
      'destino',
      (s) => app.db.postTarget.create({ data: targetData(s, s.postId, s.accountIds[1] as string) }),
    ],
  ])('[AGE-NF7] A1 não insere %s em A2 nem em B1', async (_name, insert) => {
    for (const other of [a2, b1]) {
      await expect(inside(a1, async () => insert(other))).rejects.toThrow(/row-level security/i);
    }
  });

  it('[AGE-NF7] A1 não altera nem apaga post, mídia ou destino de outra sub-conta', async () => {
    const counts = await inside(a1, async () => [
      await app.db.post.updateMany({ where: { id: a2.postId }, data: { caption: 'x' } }),
      await app.db.postMedia.deleteMany({ where: { postId: b1.postId } }),
      await app.db.postTarget.updateMany({ where: { id: b1.targetId }, data: { status: 'CANCELED' } }),
      await app.db.postTarget.deleteMany({ where: { id: a2.targetId } }),
    ]);
    expect(counts.map((r) => r.count)).toEqual([0, 0, 0, 0]);
  });
});

describe('[AGE-01.2] [AGE-01.3] referências não cruzam sub-contas, nem por fora do RLS', () => {
  const FOREIGN_KEY = /foreign key/i;

  it.each<[string, () => PromiseLike<unknown>]>([
    [
      'destino → conta',
      () => su.postTarget.create({ data: targetData(a1, a1.postId, a2.accountIds[1] as string) }),
    ],
    [
      'destino → post',
      () => su.postTarget.create({ data: targetData(a1, b1.postId, a1.accountIds[1] as string) }),
    ],
    [
      'mídia → asset',
      () =>
        su.postMedia.create({
          data: { postId: a1.postId, locationId: a1.locationId, assetId: a2.assetId, position: 1 },
        }),
    ],
    [
      'mídia → post',
      () =>
        su.postMedia.create({
          data: { postId: b1.postId, locationId: a1.locationId, assetId: a1.assetId, position: 1 },
        }),
    ],
  ])('[AGE-01.2] %s de outra sub-conta é recusada', async (_name, attempt) => {
    await expect(attempt()).rejects.toThrow(FOREIGN_KEY);
  });

  it('[AGE-01.3] posição da mídia fica entre 0 e 9', async () => {
    const media = (position: number) =>
      su.postMedia.create({
        data: { postId: a1.postId, locationId: a1.locationId, assetId: a1.assetId, position },
      });
    await expect(media(10)).rejects.toThrow(/check constraint/i);
    await expect(media(-1)).rejects.toThrow(/check constraint/i);
  });

  it('[AGE-01.2] um destino por conta no mesmo post', async () => {
    await expect(
      su.postTarget.create({ data: targetData(a1, a1.postId, a1.accountIds[0] as string) }),
    ).rejects.toThrow(/unique constraint/i);
  });

  it('[AGE-01.3] apagar o post leva mídia e destinos; apagar o asset tira a mídia do post', async () => {
    const post = await su.post.create({ data: postData(a1) });
    const asset = await su.asset.create({
      data: {
        locationId: a1.locationId,
        createdBy: a1.userId,
        kind: 'IMAGE',
        fileName: 'x.jpg',
        storageKey: `locations/${a1.locationId}/assets/${randomUUID()}`,
        mime: 'image/jpeg',
        sizeBytes: 10n,
      },
    });
    await su.postMedia.create({
      data: { postId: post.id, locationId: a1.locationId, assetId: asset.id, position: 0 },
    });
    await su.postMedia.create({
      data: { postId: post.id, locationId: a1.locationId, assetId: a1.assetId, position: 1 },
    });
    await su.postTarget.create({ data: targetData(a1, post.id, a1.accountIds[0] as string) });

    await su.asset.delete({ where: { id: asset.id } });
    expect(await su.postMedia.count({ where: { postId: post.id } })).toBe(1);

    await su.post.delete({ where: { id: post.id } });
    expect(await su.postMedia.count({ where: { postId: post.id } })).toBe(0);
    expect(await su.postTarget.count({ where: { postId: post.id } })).toBe(0);
  });
});

describe('[AGE-01.5] status e horário do post derivados pelo gatilho', () => {
  const base = Date.parse('2027-01-01T12:00:00Z');
  /** Horário do i-ésimo destino: cada um diferente, o menor não é sempre o primeiro. */
  const runAtOf = (i: number) => new Date(base + ((i * 7) % 3) * 3_600_000 + i * 60_000);

  const expectedScheduledAt = (statuses: readonly PostTargetStatus[]) => {
    const times = statuses
      .map((status, i) => (status === 'CANCELED' ? null : runAtOf(i).getTime()))
      .filter((v): v is number => v !== null);
    return times.length ? new Date(Math.min(...times)) : null;
  };

  const readPost = (id: string) =>
    su.post.findUniqueOrThrow({ where: { id }, select: { status: true, scheduledAt: true } });

  /** Todas as combinações (multiconjuntos) de 1 a 3 destinos. */
  const combos: PostTargetStatus[][] = [];
  const statuses = [...POST_TARGET_STATUSES];
  statuses.forEach((s1, i) => {
    combos.push([s1]);
    statuses.slice(i).forEach((s2, j) => {
      combos.push([s1, s2]);
      statuses.slice(i + j).forEach((s3) => combos.push([s1, s2, s3]));
    });
  });

  it('[AGE-01.5] post sem destino é rascunho sem horário', async () => {
    const post = await su.post.create({ data: postData(a1) });
    expect(await readPost(post.id)).toEqual({ status: 'DRAFT', scheduledAt: null });
  });

  it(`[AGE-01.5] inserir destinos: o gatilho bate com aggregatePostStatus nas ${combos.length} combinações`, async () => {
    const mismatches: string[] = [];
    for (const combo of combos) {
      const post = await su.post.create({ data: postData(a1) });
      await su.postTarget.createMany({
        data: combo.map((status, i) => ({
          ...targetData(a1, post.id, a1.accountIds[i] as string),
          status,
          runAt: runAtOf(i),
        })),
      });
      const got = await readPost(post.id);
      const want = { status: aggregatePostStatus(combo), scheduledAt: expectedScheduledAt(combo) };
      if (got.status !== want.status || got.scheduledAt?.getTime() !== want.scheduledAt?.getTime()) {
        mismatches.push(`[${combo.join(', ')}] → ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
      }
    }
    expect(mismatches).toEqual([]);
  }, 60_000);

  it('[AGE-01.5] mudar status, mudar horário e apagar destino recalculam, também como crm_app sob RLS', async () => {
    const run = (h: number) => new Date(base + h * 3_600_000);
    const { postId, ids } = await inside(a1, async () => {
      const post = await app.db.post.create({ data: postData(a1) });
      const created = [];
      for (const [i, hours] of [3, 1].entries()) {
        created.push(
          await app.db.postTarget.create({
            data: {
              ...targetData(a1, post.id, a1.accountIds[i] as string),
              status: 'SCHEDULED',
              runAt: run(hours),
            },
          }),
        );
      }
      return { postId: post.id, ids: created.map((c) => c.id) as [string, string] };
    });
    const [late, early] = ids;
    expect(await readPost(postId)).toEqual({ status: 'SCHEDULED', scheduledAt: run(1) });

    const step = async (fn: () => Promise<unknown>) => {
      await inside(a1, fn);
      return readPost(postId);
    };
    const target = app.db.postTarget;

    // Horário: adiantar o destino que era o mais tarde.
    expect(await step(() => target.update({ where: { id: late }, data: { runAt: run(0) } }))).toEqual({
      status: 'SCHEDULED',
      scheduledAt: run(0),
    });
    // Status: um sai para a fila, o outro é cancelado (sai do horário).
    expect(await step(() => target.update({ where: { id: late }, data: { status: 'QUEUED' } }))).toEqual({
      status: 'PUBLISHING',
      scheduledAt: run(0),
    });
    expect(await step(() => target.update({ where: { id: late }, data: { status: 'CANCELED' } }))).toEqual({
      status: 'SCHEDULED',
      scheduledAt: run(1),
    });
    expect(await step(() => target.update({ where: { id: early }, data: { status: 'PUBLISHED' } }))).toEqual({
      status: 'PUBLISHED',
      scheduledAt: run(1),
    });
    // Apagar: some o publicado, sobra só o cancelado; depois nenhum.
    expect(await step(() => target.delete({ where: { id: early } }))).toEqual({
      status: 'CANCELED',
      scheduledAt: null,
    });
    expect(await step(() => target.delete({ where: { id: late } }))).toEqual({
      status: 'DRAFT',
      scheduledAt: null,
    });
  });

  it('[AGE-01.5] destinos de posts diferentes não se misturam', async () => {
    const [p1, p2] = await Promise.all([
      su.post.create({ data: postData(a1) }),
      su.post.create({ data: postData(a1) }),
    ]);
    await su.postTarget.create({
      data: { ...targetData(a1, p1.id, a1.accountIds[0] as string), status: 'FAILED' },
    });
    await su.postTarget.create({
      data: { ...targetData(a1, p2.id, a1.accountIds[0] as string), status: 'PUBLISHED' },
    });
    expect((await readPost(p1.id)).status).toBe('FAILED');
    expect((await readPost(p2.id)).status).toBe('PUBLISHED');
  });
});

describe('[AGE-NF7] crm_system lê só ids, horários e estado', () => {
  const PERMISSION_DENIED = /permission denied/i;

  it('[AGE-NF7] lê as colunas do dispatcher, de todas as sub-contas', async () => {
    const targets = await system.$queryRaw<{ location_id: string }[]>`
      SELECT id, location_id::text, account_id, platform, status, run_at, next_attempt_at,
             queued_at, lease_until, prepared_version
        FROM post_targets`;
    expect(targets.map((r) => r.location_id)).toEqual(
      expect.arrayContaining([a1.locationId, a2.locationId, b1.locationId]),
    );
    const posts = await system.$queryRaw<{ id: string }[]>`SELECT id, version FROM posts`;
    expect(posts.map((r) => r.id)).toEqual(expect.arrayContaining([a1.postId, a2.postId, b1.postId]));
  });

  type Attempt = (db: PrismaClient) => Promise<unknown>;
  const denied: [string, Attempt][] = [
    ['legenda do post', (db) => db.$queryRaw`SELECT caption FROM posts`],
    ['legenda do destino', (db) => db.$queryRaw`SELECT caption_override FROM post_targets`],
    ['opções do destino', (db) => db.$queryRaw`SELECT options FROM post_targets`],
    ['estado do envio', (db) => db.$queryRaw`SELECT publish_state_enc FROM post_targets`],
    ['SELECT * dos destinos', (db) => db.$queryRaw`SELECT * FROM post_targets`],
    ['mídia do post', (db) => db.$queryRaw`SELECT asset_id FROM post_media`],
    ['escrita', (db) => db.$executeRaw`UPDATE post_targets SET status = 'CANCELED'`],
  ];

  it.each(denied)('[AGE-NF7] %s é negado', async (_name, attempt) => {
    await expect(attempt(system)).rejects.toThrow(PERMISSION_DENIED);
  });
});
