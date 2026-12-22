import {
  labelKey,
  type LabelFilterInput,
  type LabelTag,
  NO_CATEGORY,
  type PostLabels,
  type PostOrigin,
  postOriginOf,
  TAGS_PER_LOCATION_MAX,
  TAGS_PER_POST_MAX,
} from '@crmsociais/shared';
import { postOriginSql } from '../../common/db/post-origin';
import { Prisma } from '../../generated/prisma/client';
import type { TenantTx } from '../../prisma/app-prisma.service';
import type { AuditService } from '../audit/audit.service';
import { postNotFound, validationError } from '../posts/posts.errors';
import {
  categoryArchived,
  categoryNotFound,
  postTagLimit,
  tagLimitReached,
  tagNotFound,
} from './labels.errors';

/**
 * Categorias, tags e origem dos posts (spec 12, ADR-028): leituras e escritas sempre dentro da
 * transação de quem chama, sob RLS. Usado pelo módulo `labels`, pelos posts (composer, ação em
 * massa), pelas séries, pelas filas e pela importação CSV.
 */

// ---------------------------------------------------------------------------------------------
// Origem (CAT-03.6)
// ---------------------------------------------------------------------------------------------

/** Origem de um post lido pelo Prisma. */
export const originOf = (post: {
  native: boolean;
  queueId: string | null;
  seriesId: string | null;
  importId: string | null;
}): PostOrigin => postOriginOf(post);

// ---------------------------------------------------------------------------------------------
// Leitura nas respostas (CAT-04.1)
// ---------------------------------------------------------------------------------------------

/** Campos de categoria e tags para `include` ou `select` de um post; tags por nome. */
export const LABELS_SELECT = {
  category: { select: { id: true, name: true, color: true } },
  tagLinks: {
    orderBy: [{ tag: { nameKey: 'asc' } }, { tagId: 'asc' }],
    select: { tag: { select: { id: true, name: true } } },
  },
} satisfies Prisma.PostSelect;

type LabelsRow = Prisma.PostGetPayload<{ select: typeof LABELS_SELECT }>;

export function labelsOf(post: LabelsRow): PostLabels {
  return { category: post.category, tags: post.tagLinks.map((link) => link.tag) };
}

// ---------------------------------------------------------------------------------------------
// Filtros (CAT-04.2)
// ---------------------------------------------------------------------------------------------

/**
 * CAT-06.2: id de categoria ou tag de outra sub-conta (ou apagada) num filtro → 404
 * `CATEGORY_NOT_FOUND`/`TAG_NOT_FOUND`, como no corpo. Calendário, lista, ids e métricas.
 */
export async function assertLabelFilterExists(
  /** A transação ou o `db` do app (uma operação por vez, também sob RLS). */
  db: {
    postCategory: { count(args: { where: Prisma.PostCategoryWhereInput }): PromiseLike<number> };
    postTag: { count(args: { where: Prisma.PostTagWhereInput }): PromiseLike<number> };
  },
  locationId: string,
  filter: Pick<LabelFilterInput, 'categoryIds' | 'tagIds'>,
): Promise<void> {
  const categoryIds = [...new Set(filter.categoryIds?.filter((id) => id !== NO_CATEGORY) ?? [])];
  if (categoryIds.length > 0) {
    const found = await db.postCategory.count({ where: { locationId, id: { in: categoryIds } } });
    if (found !== categoryIds.length) throw categoryNotFound();
  }
  const tagIds = [...new Set(filter.tagIds ?? [])];
  if (tagIds.length > 0) {
    const found = await db.postTag.count({ where: { locationId, id: { in: tagIds } } });
    if (found !== tagIds.length) throw tagNotFound();
  }
}

/**
 * Filtros de categoria, tag e origem como condições SQL sobre `p` (calendário). Os ids já foram
 * conferidos por `assertLabelFilterExists`.
 */
export function labelFilterSql(filter: LabelFilterInput): Prisma.Sql[] {
  const parts: Prisma.Sql[] = [];
  if (filter.categoryIds) {
    const ids = filter.categoryIds.filter((id) => id !== NO_CATEGORY);
    const options: Prisma.Sql[] = [];
    if (ids.length > 0) {
      options.push(Prisma.sql`p.category_id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})`);
    }
    if (ids.length < filter.categoryIds.length) options.push(Prisma.sql`p.category_id IS NULL`);
    parts.push(Prisma.sql`(${Prisma.join(options, ' OR ')})`);
  }
  if (filter.tagIds) {
    parts.push(Prisma.sql`EXISTS (SELECT 1 FROM post_tag_links l WHERE l.post_id = p.id
      AND l.tag_id IN (${Prisma.join(filter.tagIds.map((id) => Prisma.sql`${id}::uuid`))}))`);
  }
  if (filter.origins) {
    // Valores do enum do schema, sempre como parâmetros.
    parts.push(Prisma.sql`${postOriginSql(Prisma.sql`p`)} IN (${Prisma.join(filter.origins)})`);
  }
  return parts;
}

/** Condição de cada origem nas colunas do post (a precedência de `postOriginSql`). */
const ORIGIN_WHERE: Record<PostOrigin, Prisma.PostWhereInput> = {
  // Spec 15 (HIS-02.6): o post importado da rede vem antes das outras origens.
  NATIVE: { native: true },
  QUEUE: { native: false, queueId: { not: null } },
  RECURRING: { native: false, queueId: null, seriesId: { not: null } },
  CSV: { native: false, queueId: null, seriesId: null, importId: { not: null } },
  COMPOSER: { native: false, queueId: null, seriesId: null, importId: null },
};

/** Os mesmos filtros no `where` do Prisma (lista e seleção em massa). */
export function labelFilterWhere(filter: LabelFilterInput): Prisma.PostWhereInput[] {
  const parts: Prisma.PostWhereInput[] = [];
  if (filter.categoryIds) {
    const ids = filter.categoryIds.filter((id) => id !== NO_CATEGORY);
    const options: Prisma.PostWhereInput[] = [];
    if (ids.length > 0) options.push({ categoryId: { in: ids } });
    if (ids.length < filter.categoryIds.length) options.push({ categoryId: null });
    parts.push({ OR: options });
  }
  if (filter.tagIds) parts.push({ tagLinks: { some: { tagId: { in: filter.tagIds } } } });
  if (filter.origins) parts.push({ OR: filter.origins.map((origin) => ORIGIN_WHERE[origin]) });
  return parts;
}

// ---------------------------------------------------------------------------------------------
// Conferências
// ---------------------------------------------------------------------------------------------

/**
 * Categoria que se pode pôr num post: da sub-conta (senão 404) e não arquivada (422), a menos que
 * seja a que o post já tem (seção 3.4).
 */
export async function assertCategoryUsable(
  tx: TenantTx,
  locationId: string,
  categoryId: string,
  current: string | null = null,
): Promise<void> {
  // `FOR KEY SHARE`: quem apaga a categoria espera a escrita da marcação nesta transação (ou, se
  // apagou antes, ela some daqui), e a FK nunca vira 500.
  const [category] = await tx.$queryRaw<{ archived_at: Date | null }[]>`
    SELECT archived_at FROM post_categories
    WHERE id = ${categoryId}::uuid AND location_id = ${locationId}::uuid
    FOR KEY SHARE`;
  if (!category) throw categoryNotFound();
  if (category.archived_at && categoryId !== current) throw categoryArchived();
}

/** Todas as tags são da sub-conta (senão 404, CAT-06.2), travadas como a categoria acima. */
export async function assertTagsExist(tx: TenantTx, locationId: string, tagIds: readonly string[]) {
  const unique = [...new Set(tagIds)];
  if (unique.length === 0) return;
  const found = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM post_tags
    WHERE location_id = ${locationId}::uuid
      AND id IN (${Prisma.join(unique.map((id) => Prisma.sql`${id}::uuid`))})
    ORDER BY id
    FOR KEY SHARE`;
  if (found.length !== unique.length) throw tagNotFound();
}

/**
 * Trava a sub-conta (`FOR NO KEY UPDATE`, compatível com as FKs que apontam para ela): serializa
 * quem cria categorias ou tags nela, para os tetos (CAT-01.4, CAT-02.3) valerem com pedidos
 * simultâneos. A mesma trava das filas.
 */
export async function lockLocationLabels(tx: TenantTx, locationId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM locations WHERE id = ${locationId}::uuid FOR NO KEY UPDATE`;
}

/** Chave de um nome; nome sem nenhuma letra que sobre na chave é recusado (CHECK `name_key`). */
export function nameKeyOf(name: string, path = 'name'): string {
  const key = labelKey(name);
  if (key === '') {
    throw validationError('Informe um nome', { issues: [{ path, message: 'Informe um nome' }] });
  }
  return key;
}

// ---------------------------------------------------------------------------------------------
// Tags por nome (composer e importação)
// ---------------------------------------------------------------------------------------------

/**
 * As tags com esses nomes, criando as que faltam (CAT-02.1), na ordem pedida e sem repetir pela
 * chave. Recusa com `TAG_LIMIT_REACHED` se as novas passarem do teto da sub-conta. Devolve também
 * as criadas, para a auditoria, e as tags pela `name_key` gravada (a importação casa cada linha
 * por ela, sem recalcular a chave do nome).
 */
export async function resolveTagNames(
  tx: TenantTx,
  locationId: string,
  names: readonly string[],
): Promise<{ tags: LabelTag[]; created: LabelTag[]; byKey: ReadonlyMap<string, LabelTag> }> {
  const wanted = new Map<string, string>();
  for (const name of names) {
    const key = nameKeyOf(name, 'names');
    if (!wanted.has(key)) wanted.set(key, name.trim());
  }
  if (wanted.size === 0) return { tags: [], created: [], byKey: new Map() };
  await lockLocationLabels(tx, locationId);
  const keys = [...wanted.keys()];
  const existing = await tx.postTag.findMany({
    where: { locationId, nameKey: { in: keys } },
    select: { id: true, name: true, nameKey: true },
  });
  const byKey = new Map<string, LabelTag>(
    existing.map((tag) => [tag.nameKey, { id: tag.id, name: tag.name }]),
  );
  const missing = keys.filter((key) => !byKey.has(key));
  const created: LabelTag[] = [];
  if (missing.length > 0) {
    const count = await tx.postTag.count({ where: { locationId } });
    if (count + missing.length > TAGS_PER_LOCATION_MAX) throw tagLimitReached();
    for (const key of missing) {
      const tag = await tx.postTag.create({
        data: { locationId, name: wanted.get(key)!, nameKey: key },
        select: { id: true, name: true, nameKey: true },
      });
      const { nameKey, ...fresh } = tag;
      byKey.set(nameKey, fresh);
      created.push(fresh);
    }
  }
  return { tags: keys.map((key) => byKey.get(key)!), created, byKey };
}

// ---------------------------------------------------------------------------------------------
// Marcar um post (CAT-03.1, CAT-03.2, CAT-03.5)
// ---------------------------------------------------------------------------------------------

export interface LabelsChange {
  /** `undefined` mantém; `null` = "Sem categoria". */
  categoryId?: string | null;
  /** Substitui as tags. */
  tagIds?: readonly string[];
  /** Junta às tags que o post já tem ("Adicionar tags"). */
  addTagIds?: readonly string[];
}

export interface LabelIds {
  categoryId: string | null;
  tagIds: string[];
}

/** Categoria e ids das tags de um post. */
export async function readPostLabelIds(tx: TenantTx, locationId: string, postId: string): Promise<LabelIds> {
  const post = await tx.post.findFirstOrThrow({
    where: { id: postId, locationId },
    select: { categoryId: true, tagLinks: { select: { tagId: true } } },
  });
  return { categoryId: post.categoryId, tagIds: post.tagLinks.map((link) => link.tagId) };
}

/**
 * Grava categoria e tags de um post já travado, sem mexer em `version`, `updated_at`, `updated_by`
 * nem na aprovação (CAT-03.2, ADR-028): o `UPDATE` vai direto na coluna, sem o `@updatedAt` do
 * Prisma. Devolve o antes e o depois, ou `null` se nada mudou.
 */
export async function writePostLabels(
  tx: TenantTx,
  locationId: string,
  postId: string,
  change: LabelsChange,
  /** A categoria já foi conferida por quem chama (cópia do modelo da fila para os posts dele). */
  options: { categoryChecked?: boolean } = {},
): Promise<{ before: LabelIds; after: LabelIds } | null> {
  const before = await readPostLabelIds(tx, locationId, postId);
  const categoryId = change.categoryId === undefined ? before.categoryId : change.categoryId;
  if (categoryId !== null && categoryId !== before.categoryId && !options.categoryChecked) {
    await assertCategoryUsable(tx, locationId, categoryId, before.categoryId);
  }
  const tagIds = change.tagIds
    ? [...new Set(change.tagIds)]
    : change.addTagIds
      ? [...new Set([...before.tagIds, ...change.addTagIds])]
      : before.tagIds;
  if (tagIds.length > TAGS_PER_POST_MAX) throw postTagLimit();
  const current = new Set(before.tagIds);
  const added = tagIds.filter((id) => !current.has(id));
  const kept = new Set(tagIds);
  const removed = before.tagIds.filter((id) => !kept.has(id));
  await assertTagsExist(tx, locationId, added);

  if (categoryId === before.categoryId && added.length === 0 && removed.length === 0) return null;
  if (categoryId !== before.categoryId) {
    await tx.$executeRaw`UPDATE posts SET category_id = ${categoryId}::uuid
      WHERE id = ${postId}::uuid AND location_id = ${locationId}::uuid`;
  }
  if (removed.length > 0) {
    await tx.postTagLink.deleteMany({ where: { postId, locationId, tagId: { in: removed } } });
  }
  if (added.length > 0) {
    await tx.postTagLink.createMany({ data: added.map((tagId) => ({ postId, locationId, tagId })) });
  }
  return { before, after: { categoryId, tagIds } };
}

/**
 * Trava um post visível (não apagado, não modelo oculto) para marcar; inexistente, apagado,
 * modelo ou de outra sub-conta → 404 `POST_NOT_FOUND`. `FOR NO KEY UPDATE`: os links novos (FK)
 * não esperam a trava.
 */
export async function lockVisiblePost(tx: TenantTx, locationId: string, postId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM posts
    WHERE id = ${postId}::uuid AND location_id = ${locationId}::uuid AND deleted_at IS NULL
      AND NOT is_series_template
    FOR NO KEY UPDATE`;
  if (rows.length === 0) throw postNotFound();
}

/**
 * Marca um post visível (rota de labels e ação em massa): trava, grava e audita
 * `post.labels_changed`. Não é recusado pelo estado do post (CAT-03.2).
 */
export async function changePostLabels(
  tx: TenantTx,
  audit: AuditService,
  locationId: string,
  postId: string,
  change: LabelsChange,
  auditData: Record<string, unknown> = {},
): Promise<boolean> {
  await lockVisiblePost(tx, locationId, postId);
  const result = await writePostLabels(tx, locationId, postId, change);
  if (!result) return false;
  await audit.record(
    {
      action: 'post.labels_changed',
      entity: 'post',
      entityId: postId,
      data: { ...labelsAuditData(result.before, result.after), ...auditData },
    },
    tx,
  );
  return true;
}

/** O que muda, só com ids (sem nomes). */
export function labelsAuditData(before: LabelIds, after: LabelIds) {
  const had = new Set(before.tagIds);
  const has = new Set(after.tagIds);
  return {
    ...(before.categoryId !== after.categoryId && {
      category: { from: before.categoryId, to: after.categoryId },
    }),
    tagsAdded: after.tagIds.filter((id) => !had.has(id)),
    tagsRemoved: before.tagIds.filter((id) => !has.has(id)),
  };
}

/** Marcação de um post lida de novo (resposta do `PUT …/labels`). */
export async function readPostLabels(tx: TenantTx, locationId: string, postId: string): Promise<PostLabels> {
  const post = await tx.post.findFirstOrThrow({ where: { id: postId, locationId }, select: LABELS_SELECT });
  return labelsOf(post);
}
