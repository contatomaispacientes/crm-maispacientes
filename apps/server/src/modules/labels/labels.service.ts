import {
  can,
  CATEGORIES_PER_LOCATION_MAX,
  type CategoryDeleteResponse,
  type CategoryInput,
  type CategoryItem,
  type CategoryListResponse,
  type CategoryUpdateInput,
  type PostLabels,
  type PostLabelsInput,
  type TagDeleteResponse,
  type TagInput,
  type TagItem,
  type TagListResponse,
  type TagResolveInput,
  type TagResolveResponse,
} from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import { tenantContext } from '../../common/tenant/tenant-context';
import type { Prisma } from '../../generated/prisma/client';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { isUniqueViolation } from '../posts/occurrences';
import { forbidden } from '../posts/posts.errors';
import {
  changePostLabels,
  lockLocationLabels,
  nameKeyOf,
  readPostLabels,
  resolveTagNames,
} from './label-store';
import {
  categoryLimitReached,
  categoryNameTaken,
  categoryNotFound,
  tagNameTaken,
  tagNotFound,
} from './labels.errors';

/** Posts que contam (CAT-01.1): não apagados e sem os modelos ocultos de série e fila. */
const COUNTED_POST = { deletedAt: null, isSeriesTemplate: false } satisfies Prisma.PostWhereInput;

const CATEGORY_SELECT = {
  id: true,
  name: true,
  color: true,
  archivedAt: true,
} satisfies Prisma.PostCategorySelect;
type CategoryRow = Prisma.PostCategoryGetPayload<{ select: typeof CATEGORY_SELECT }>;

const toCategory = (row: CategoryRow, postCount: number): CategoryItem => ({
  id: row.id,
  name: row.name,
  color: row.color,
  archived: row.archivedAt !== null,
  postCount,
});

/**
 * Categorias e tags da sub-conta (spec 12, CAT-01, CAT-02) e a marcação de um post (CAT-03.1,
 * CAT-03.2). O RLS limita tudo à sub-conta da URL; o `locationId` nos filtros é a segunda barreira.
 */
@Injectable()
export class LabelsService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
  ) {}

  // ------------------------------------------------------------------------------------------
  // Categorias (CAT-01)
  // ------------------------------------------------------------------------------------------

  /** CAT-01.1: todas, arquivadas incluídas, por nome, com o número de posts. */
  listCategories(locationId: string): Promise<CategoryListResponse> {
    return this.prisma.tenantTransaction(async (tx) => {
      const rows = await tx.postCategory.findMany({
        where: { locationId },
        orderBy: [{ nameKey: 'asc' }, { id: 'asc' }],
        select: CATEGORY_SELECT,
      });
      const counts = await this.categoryCounts(tx, locationId);
      return { items: rows.map((row) => toCategory(row, counts.get(row.id) ?? 0)) };
    });
  }

  /** CAT-01.1, CAT-01.4 */
  async createCategory(locationId: string, userId: string, input: CategoryInput): Promise<CategoryItem> {
    const nameKey = nameKeyOf(input.name);
    return this.prisma.tenantTransaction(async (tx) => {
      await lockLocationLabels(tx, locationId);
      if ((await tx.postCategory.count({ where: { locationId } })) >= CATEGORIES_PER_LOCATION_MAX) {
        throw categoryLimitReached();
      }
      if (await tx.postCategory.findFirst({ where: { locationId, nameKey }, select: { id: true } })) {
        throw categoryNameTaken();
      }
      const row = await uniqueOr(categoryNameTaken, () =>
        tx.postCategory.create({
          data: { locationId, name: input.name, nameKey, color: input.color, createdBy: userId },
          select: CATEGORY_SELECT,
        }),
      );
      await this.audit.record(
        { action: 'category.created', entity: 'category', entityId: row.id, data: { color: input.color } },
        tx,
      );
      return toCategory(row, 0);
    });
  }

  /** CAT-01.2: renomear e trocar a cor (POSTS_EDIT); arquivar e desarquivar (POSTS_PUBLISH, CAT-06.1). */
  async updateCategory(
    locationId: string,
    categoryId: string,
    input: CategoryUpdateInput,
  ): Promise<CategoryItem> {
    if (input.archived !== undefined && !canPublish()) throw forbidden();
    const nameKey = input.name !== undefined ? nameKeyOf(input.name) : undefined;
    return this.prisma.tenantTransaction(async (tx) => {
      await lockLocationLabels(tx, locationId);
      const current = await tx.postCategory.findFirst({
        where: { id: categoryId, locationId },
        select: { ...CATEGORY_SELECT, nameKey: true },
      });
      if (!current) throw categoryNotFound();
      if (
        nameKey !== undefined &&
        nameKey !== current.nameKey &&
        (await tx.postCategory.findFirst({ where: { locationId, nameKey }, select: { id: true } }))
      ) {
        throw categoryNameTaken();
      }
      const renamed = input.name !== undefined && input.name !== current.name;
      const recolored = input.color !== undefined && input.color !== current.color;
      const archiving =
        input.archived !== undefined && input.archived !== (current.archivedAt !== null)
          ? input.archived
          : null;
      const row = await uniqueOr(categoryNameTaken, () =>
        tx.postCategory.update({
          where: { id: categoryId },
          data: {
            ...(renamed && { name: input.name, nameKey }),
            ...(recolored && { color: input.color }),
            ...(archiving !== null && { archivedAt: archiving ? new Date() : null }),
          },
          select: CATEGORY_SELECT,
        }),
      );
      if (renamed || recolored) {
        await this.audit.record(
          {
            action: 'category.updated',
            entity: 'category',
            entityId: categoryId,
            data: { renamed, ...(recolored && { color: { from: current.color, to: input.color } }) },
          },
          tx,
        );
      }
      if (archiving !== null) {
        await this.audit.record(
          {
            action: archiving ? 'category.archived' : 'category.unarchived',
            entity: 'category',
            entityId: categoryId,
          },
          tx,
        );
      }
      const counts = await this.categoryCounts(tx, locationId, categoryId);
      return toCategory(row, counts.get(categoryId) ?? 0);
    });
  }

  /** CAT-01.3: os posts dela ficam "Sem categoria" (FK `ON DELETE SET NULL`). */
  deleteCategory(locationId: string, categoryId: string): Promise<CategoryDeleteResponse> {
    return this.prisma.tenantTransaction(async (tx) => {
      const found = await tx.postCategory.findFirst({
        where: { id: categoryId, locationId },
        select: { id: true },
      });
      if (!found) throw categoryNotFound();
      const postsCleared = await tx.post.count({ where: { locationId, categoryId, ...COUNTED_POST } });
      await tx.postCategory.delete({ where: { id: categoryId } });
      await this.audit.record(
        { action: 'category.deleted', entity: 'category', entityId: categoryId, data: { postsCleared } },
        tx,
      );
      return { postsCleared };
    });
  }

  // ------------------------------------------------------------------------------------------
  // Tags (CAT-02)
  // ------------------------------------------------------------------------------------------

  /** CAT-02.1: todas, por nome, com o número de posts. */
  listTags(locationId: string): Promise<TagListResponse> {
    return this.prisma.tenantTransaction(async (tx) => {
      const rows = await tx.postTag.findMany({
        where: { locationId },
        orderBy: [{ nameKey: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true },
      });
      const counts = await this.tagCounts(tx, locationId);
      return { items: rows.map((row) => ({ ...row, postCount: counts.get(row.id) ?? 0 })) };
    });
  }

  /** CAT-02.1, CAT-02.3: um nome que já existe (sem maiúsculas nem acentos) reaproveita a tag. */
  async createTag(locationId: string, input: TagInput): Promise<TagItem> {
    return this.prisma.tenantTransaction(async (tx) => {
      const { tags, created } = await resolveTagNames(tx, locationId, [input.name]);
      const tag = tags[0]!;
      await this.auditCreated(tx, created);
      const counts =
        created.length > 0 ? new Map<string, number>() : await this.tagCounts(tx, locationId, tag.id);
      return { ...tag, postCount: counts.get(tag.id) ?? 0 };
    });
  }

  /** Composer: as tags dos nomes digitados, criando as que faltam (seção 3.3). */
  resolveTags(locationId: string, input: TagResolveInput): Promise<TagResolveResponse> {
    return this.prisma.tenantTransaction(async (tx) => {
      const { tags, created } = await resolveTagNames(tx, locationId, input.names);
      await this.auditCreated(tx, created);
      return { tags };
    });
  }

  /** CAT-02.2, CAT-02.3 */
  async renameTag(locationId: string, tagId: string, input: TagInput): Promise<TagItem> {
    const nameKey = nameKeyOf(input.name);
    return this.prisma.tenantTransaction(async (tx) => {
      await lockLocationLabels(tx, locationId);
      const current = await tx.postTag.findFirst({
        where: { id: tagId, locationId },
        select: { id: true, name: true, nameKey: true },
      });
      if (!current) throw tagNotFound();
      if (
        nameKey !== current.nameKey &&
        (await tx.postTag.findFirst({ where: { locationId, nameKey }, select: { id: true } }))
      ) {
        throw tagNameTaken();
      }
      let tag = { id: current.id, name: current.name };
      if (input.name !== current.name) {
        tag = await uniqueOr(tagNameTaken, () =>
          tx.postTag.update({
            where: { id: tagId },
            data: { name: input.name, nameKey },
            select: { id: true, name: true },
          }),
        );
        await this.audit.record({ action: 'tag.renamed', entity: 'tag', entityId: tagId }, tx);
      }
      const counts = await this.tagCounts(tx, locationId, tagId);
      return { ...tag, postCount: counts.get(tagId) ?? 0 };
    });
  }

  /** CAT-02.2: sai de todos os posts (links em cascata). */
  deleteTag(locationId: string, tagId: string): Promise<TagDeleteResponse> {
    return this.prisma.tenantTransaction(async (tx) => {
      const found = await tx.postTag.findFirst({ where: { id: tagId, locationId }, select: { id: true } });
      if (!found) throw tagNotFound();
      const postsCleared = await tx.postTagLink.count({
        where: { tagId, locationId, post: COUNTED_POST },
      });
      await tx.postTag.delete({ where: { id: tagId } });
      await this.audit.record(
        { action: 'tag.deleted', entity: 'tag', entityId: tagId, data: { postsCleared } },
        tx,
      );
      return { postsCleared };
    });
  }

  // ------------------------------------------------------------------------------------------
  // Marcação de um post (CAT-03.1, CAT-03.2)
  // ------------------------------------------------------------------------------------------

  /**
   * `PUT posts/:postId/labels`: substitui categoria e tags de qualquer post visível, publicado
   * inclusive, sem mudar versão, aprovação nem `updated_by`.
   */
  setPostLabels(locationId: string, postId: string, input: PostLabelsInput): Promise<PostLabels> {
    return this.prisma.tenantTransaction(async (tx) => {
      await changePostLabels(tx, this.audit, locationId, postId, {
        categoryId: input.categoryId,
        tagIds: input.tagIds,
      });
      return readPostLabels(tx, locationId, postId);
    });
  }

  // ------------------------------------------------------------------------------------------
  // Apoio
  // ------------------------------------------------------------------------------------------

  private async auditCreated(tx: TenantTx, created: { id: string }[]) {
    for (const tag of created) {
      await this.audit.record({ action: 'tag.created', entity: 'tag', entityId: tag.id }, tx);
    }
  }

  private async categoryCounts(tx: TenantTx, locationId: string, categoryId?: string) {
    const groups = await tx.post.groupBy({
      by: ['categoryId'],
      where: { locationId, ...COUNTED_POST, categoryId: categoryId ?? { not: null } },
      _count: { _all: true },
    });
    return new Map(groups.map((g) => [g.categoryId!, g._count._all]));
  }

  private async tagCounts(tx: TenantTx, locationId: string, tagId?: string) {
    const groups = await tx.postTagLink.groupBy({
      by: ['tagId'],
      where: { locationId, ...(tagId && { tagId }), post: COUNTED_POST },
      _count: { _all: true },
    });
    return new Map(groups.map((g) => [g.tagId, g._count._all]));
  }
}

/** Corrida que escapou da trava (não deveria): o único vira o erro do nome. */
async function uniqueOr<T>(error: () => Error, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (caught) {
    if (isUniqueViolation(caught)) throw error();
    throw caught;
  }
}

/** POSTS_PUBLISH no papel efetivo da sub-conta (a rota só exigiu POSTS_EDIT). */
function canPublish(): boolean {
  const { agencyRole, locationRole } = tenantContext.get();
  return !!agencyRole && can({ agencyRole, locationRole }, 'POSTS_PUBLISH');
}
