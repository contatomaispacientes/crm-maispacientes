/**
 * Schema da spec 12 (data-model.md, "Tabelas da spec 12"): categorias, tags e links isolados por
 * RLS, presos a posts da mesma sub-conta, CHECKs, nomes únicos pela chave, apagar categoria ou tag
 * solta os posts e o crm_system sem acesso.
 */
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { labelKey } from '@crmsociais/shared';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { AppPrismaService } from '../../src/prisma/app-prisma.service';
import { rawClient, seedTenants, superClient, type TenantFixture } from '../db';

interface Scope {
  agencyId: string;
  locationId: string;
  userId: string;
  categoryId: string;
  tagId: string;
  postId: string;
}

let su: PrismaClient;
let system: PrismaClient;
let app: AppPrismaService;
let t: TenantFixture;
let a1: Scope;
let a2: Scope;
let b1: Scope;

const CHECK = /check constraint/i;
const RLS = /row-level security/i;
const FK = /foreign key/i;
const UNIQUE = /unique constraint/i;

let names = 0;
const categoryData = (s: Pick<Scope, 'locationId' | 'userId'>, name = `Categoria ${(names += 1)}`) => ({
  locationId: s.locationId,
  name,
  nameKey: labelKey(name),
  color: 'BLUE' as const,
  createdBy: s.userId,
});
const tagData = (s: Pick<Scope, 'locationId'>, name = `tag-${(names += 1)}`) => ({
  locationId: s.locationId,
  name,
  nameKey: labelKey(name),
});

async function newPost(s: Pick<Scope, 'locationId' | 'userId'>, extra: Record<string, unknown> = {}) {
  const { id } = await su.post.create({
    data: { locationId: s.locationId, caption: 'Legenda', createdBy: s.userId, ...extra },
  });
  return id;
}

async function seedScope(agencyId: string, locationId: string): Promise<Scope> {
  const { id: userId } = await su.user.findFirstOrThrow({ where: { agencyId } });
  const base = { locationId, userId };
  const { id: categoryId } = await su.postCategory.create({ data: categoryData(base) });
  const { id: tagId } = await su.postTag.create({ data: tagData(base) });
  const postId = await newPost(base, { categoryId });
  await su.postTagLink.create({ data: { postId, tagId, locationId } });
  return { agencyId, locationId, userId, categoryId, tagId, postId };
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

describe('[CAT-06.2] RLS de categorias, tags e links', () => {
  const readAll = async () => [
    ...(await app.db.postCategory.findMany()).map((r) => r.locationId),
    ...(await app.db.postTag.findMany()).map((r) => r.locationId),
    ...(await app.db.postTagLink.findMany()).map((r) => r.locationId),
  ];

  it('[CAT-06.2] a sub-conta A1 lê só as categorias, tags e links dela', async () => {
    const seen = await inside(a1, readAll);
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(new Set(seen)).toEqual(new Set([a1.locationId]));
  });

  it('[CAT-06.2] sem contexto, nenhuma linha', async () => {
    expect(await readAll()).toEqual([]);
  });

  it('[CAT-06.2] A1 não cria categoria, tag nem link em A2 ou B1', async () => {
    for (const other of [a2, b1]) {
      await expect(
        inside(a1, () => app.db.postCategory.create({ data: categoryData(other) })),
      ).rejects.toThrow(RLS);
      await expect(inside(a1, () => app.db.postTag.create({ data: tagData(other) }))).rejects.toThrow(RLS);
      const tag = await su.postTag.create({ data: tagData(other) });
      await expect(
        inside(a1, () =>
          app.db.postTagLink.create({
            data: { postId: other.postId, tagId: tag.id, locationId: other.locationId },
          }),
        ),
      ).rejects.toThrow(RLS);
    }
  });

  it('[CAT-06.2] A1 não altera nem apaga categoria, tag ou link de outra sub-conta', async () => {
    const counts = await inside(a1, async () => [
      await app.db.postCategory.updateMany({
        where: { id: a2.categoryId },
        data: { archivedAt: new Date() },
      }),
      await app.db.postCategory.deleteMany({ where: { id: b1.categoryId } }),
      await app.db.postTag.updateMany({ where: { id: a2.tagId }, data: { name: 'x' } }),
      await app.db.postTag.deleteMany({ where: { id: b1.tagId } }),
      await app.db.postTagLink.deleteMany({ where: { postId: a2.postId } }),
    ]);
    expect(counts.map((r) => r.count)).toEqual([0, 0, 0, 0, 0]);
  });

  it('[CAT-06.2] A1 grava e lê a própria categoria, tag e link', async () => {
    const result = await inside(a1, async () => {
      const category = await app.db.postCategory.create({ data: categoryData(a1) });
      const tag = await app.db.postTag.create({ data: tagData(a1) });
      await app.db.post.update({ where: { id: a1.postId }, data: { categoryId: category.id } });
      await app.db.postTagLink.create({
        data: { postId: a1.postId, tagId: tag.id, locationId: a1.locationId },
      });
      return { category, tag };
    });
    expect(result.category).toMatchObject({ color: 'BLUE', archivedAt: null });
    await su.post.update({ where: { id: a1.postId }, data: { categoryId: a1.categoryId } });
    await su.postTag.delete({ where: { id: result.tag.id } });
    await su.postCategory.delete({ where: { id: result.category.id } });
  });
});

describe('[CAT-06.2] presos à mesma sub-conta', () => {
  it('[CAT-06.2] categoria ou tag de outra sub-conta é recusada pela FK composta, mesmo sem RLS', async () => {
    await expect(newPost(a1, { categoryId: a2.categoryId })).rejects.toThrow(FK);
    await expect(
      su.postTagLink.create({ data: { postId: a1.postId, tagId: b1.tagId, locationId: a1.locationId } }),
    ).rejects.toThrow(FK);
    await expect(
      su.postTagLink.create({ data: { postId: a2.postId, tagId: a1.tagId, locationId: a1.locationId } }),
    ).rejects.toThrow(FK);
  });

  it('[CAT-01.3] apagar a categoria solta os posts sem apagá-los', async () => {
    const category = await su.postCategory.create({ data: categoryData(a1) });
    const post = await newPost(a1, { categoryId: category.id });
    await su.postCategory.delete({ where: { id: category.id } });
    expect(await su.post.findUniqueOrThrow({ where: { id: post } })).toMatchObject({
      categoryId: null,
      locationId: a1.locationId,
      deletedAt: null,
    });
  });

  it('[CAT-02.2] apagar a tag tira a tag de todos os posts', async () => {
    const tag = await su.postTag.create({ data: tagData(a1) });
    const posts = [await newPost(a1), await newPost(a1)];
    for (const postId of posts) {
      await su.postTagLink.create({ data: { postId, tagId: tag.id, locationId: a1.locationId } });
    }
    await su.postTag.delete({ where: { id: tag.id } });
    expect(await su.postTagLink.count({ where: { tagId: tag.id } })).toBe(0);
    expect(await su.post.count({ where: { id: { in: posts } } })).toBe(2);
  });

  it('[CAT-02.2] apagar o post de vez remove os links', async () => {
    const post = await newPost(a1);
    await su.postTagLink.create({ data: { postId: post, tagId: a1.tagId, locationId: a1.locationId } });
    await su.post.delete({ where: { id: post } });
    expect(await su.postTagLink.count({ where: { postId: post } })).toBe(0);
  });

  it('[CAT-02.1] a mesma tag não entra duas vezes no post', async () => {
    await expect(
      su.postTagLink.create({ data: { postId: a1.postId, tagId: a1.tagId, locationId: a1.locationId } }),
    ).rejects.toThrow(UNIQUE);
  });
});

describe('[CAT-01.1] limites das colunas', () => {
  it('[CAT-01.1] nome de categoria de 1 a 40 e chave não vazia', async () => {
    await expect(su.postCategory.create({ data: { ...categoryData(a1), name: '' } })).rejects.toThrow(CHECK);
    await expect(su.postCategory.create({ data: categoryData(a1, 'x'.repeat(41)) })).rejects.toThrow(CHECK);
    await expect(su.postCategory.create({ data: { ...categoryData(a1), nameKey: '' } })).rejects.toThrow(
      CHECK,
    );
    await su.postCategory.create({ data: categoryData(a1, 'y'.repeat(40)) });
  });

  it('[CAT-02.1] nome de tag de 1 a 40, sem # no início', async () => {
    await expect(su.postTag.create({ data: tagData(a1, '#cardio') })).rejects.toThrow(CHECK);
    await expect(su.postTag.create({ data: tagData(a1, 'x'.repeat(41)) })).rejects.toThrow(CHECK);
    await su.postTag.create({ data: tagData(a1, 'cardio#1') });
  });

  it('[CAT-01.4] nome único na sub-conta pela chave; outra sub-conta pode repetir', async () => {
    await su.postCategory.create({ data: categoryData(a1, 'Dica de Saúde') });
    await expect(su.postCategory.create({ data: categoryData(a1, 'dica de  saude') })).rejects.toThrow(
      UNIQUE,
    );
    await su.postCategory.create({ data: categoryData(a2, 'Dica de Saúde') });
    await su.postTag.create({ data: tagData(a1, 'Prevenção') });
    await expect(su.postTag.create({ data: tagData(a1, 'prevencao') })).rejects.toThrow(UNIQUE);
    await su.postTag.create({ data: tagData(b1, 'prevencao') });
  });
});

describe('[CAT-06.2] crm_system sem acesso', () => {
  const PERMISSION_DENIED = /permission denied/i;
  type Attempt = (db: PrismaClient) => Promise<unknown>;
  const denied: [string, Attempt][] = [
    ['categorias', (db) => db.$queryRaw`SELECT id FROM post_categories`],
    ['tags', (db) => db.$queryRaw`SELECT id FROM post_tags`],
    ['links', (db) => db.$queryRaw`SELECT post_id FROM post_tag_links`],
    ['coluna nova de posts', (db) => db.$queryRaw`SELECT category_id FROM posts`],
    ['escrita', (db) => db.$executeRaw`DELETE FROM post_tag_links`],
  ];

  it.each(denied)('[CAT-06.2] %s é negado', async (_name, attempt) => {
    await expect(attempt(system)).rejects.toThrow(PERMISSION_DENIED);
  });
});
