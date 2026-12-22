/** Contratos de categorias, tags e origem (spec 12, seção 3.3). */
import {
  CATEGORIES_PER_LOCATION_MAX,
  CATEGORY_COLORS,
  type CategoryColor,
  LABEL_NAME_MAX,
  NO_CATEGORY,
  POST_ORIGINS,
  stripTagHash,
  TAG_FILTER_MAX,
  TAGS_PER_POST_MAX,
  TAGS_PER_POST_MESSAGE,
} from '../labels.js';
import { z } from '../zod.js';
import { EMPTY_UPDATE_ERROR, hasSomeValue, safeText, UuidSchema } from './common.js';

export const CategoryColorEnum = z.enum(CATEGORY_COLORS);
export const PostOriginEnum = z.enum(POST_ORIGINS);

const hasNoRepeats = (values: readonly unknown[]) => new Set(values).size === values.length;
const NO_REPEATS_ERROR = { error: 'Há itens repetidos' };
/** Na query string, listas chegam como texto único, separado por vírgula ou repetido. */
const splitCsv = (value: unknown) => (typeof value === 'string' ? value.split(',') : value);

/** Nome de categoria: 1 a 40 caracteres, sem byte nulo (CAT-01.1). */
export const CategoryName = safeText(1, LABEL_NAME_MAX);
/**
 * Nome de tag: o `#` digitado no começo é tirado antes de conferir 1 a 40 caracteres (CAT-02.1);
 * o banco recusa `#` inicial por CHECK.
 */
export const TagName = z.preprocess(
  (value) => (typeof value === 'string' ? stripTagHash(value) : value),
  safeText(1, LABEL_NAME_MAX),
);

/** `POST categories` (CAT-01.1). */
export const CategoryBody = z.strictObject({ name: CategoryName, color: CategoryColorEnum });
export type CategoryInput = z.infer<typeof CategoryBody>;

/** `PATCH categories/:categoryId` (CAT-01.2): só o que muda (ao menos um campo). */
export const CategoryUpdateBody = z
  .strictObject({
    name: CategoryName.optional(),
    color: CategoryColorEnum.optional(),
    /** `true` arquiva, `false` desarquiva. */
    archived: z.boolean().optional(),
  })
  .refine(hasSomeValue, EMPTY_UPDATE_ERROR);
export type CategoryUpdateInput = z.infer<typeof CategoryUpdateBody>;

/** `POST tags` e `PATCH tags/:tagId` (CAT-02.1, CAT-02.2). */
export const TagBody = z.strictObject({ name: TagName });
export type TagInput = z.infer<typeof TagBody>;

/** Tags de um post: até 10, sem repetir (CAT-02.3). */
const TagIds = z
  .array(UuidSchema)
  .max(TAGS_PER_POST_MAX, { error: TAGS_PER_POST_MESSAGE })
  .refine(hasNoRepeats, NO_REPEATS_ERROR);

/**
 * `PUT posts/:postId/labels` e `PUT queues/:queueId/items/:itemId/labels` (CAT-03.1, CAT-03.3): a
 * marcação inteira do post (substitui categoria e tags). `categoryId: null` = "Sem categoria".
 */
export const PostLabelsBody = z.strictObject({
  categoryId: UuidSchema.nullable(),
  tagIds: TagIds,
});
export type PostLabelsInput = z.infer<typeof PostLabelsBody>;

/**
 * `POST tags/resolve` (composer): devolve as tags com esses nomes, criando as que faltam, na ordem
 * pedida. Nomes iguais pela `labelKey` viram a mesma tag.
 */
export const TagResolveBody = z.strictObject({
  names: z.array(TagName).min(1).max(TAGS_PER_POST_MAX),
});
export type TagResolveInput = z.infer<typeof TagResolveBody>;

/** Campos opcionais da criação do post (`CreatePostBody`): o post novo nasce marcado (CAT-03.1). */
export const createPostLabelsShape = {
  categoryId: UuidSchema.nullable().optional(),
  tagIds: TagIds.optional(),
};

/**
 * Filtros de categoria, tag e origem (CAT-04.2, CAT-05.1), na forma de lista por vírgula dos
 * filtros atuais. Entram em `ListPostsQuery`, `CalendarQuery` e no filtro das métricas.
 * - `categoryIds`: ids ou `NONE` ("Sem categoria"), de 1 a 51, sem repetir.
 * - `tagIds`: de 1 a 20 ids; o post entra se tiver qualquer uma.
 * - `origins`: de 1 a 5 origens (`NATIVE` desde a spec 15).
 */
export const labelFilterShape = {
  categoryIds: z
    .preprocess(
      splitCsv,
      z
        .array(z.union([UuidSchema, z.literal(NO_CATEGORY)]))
        .min(1)
        .max(CATEGORIES_PER_LOCATION_MAX + 1)
        .refine(hasNoRepeats, NO_REPEATS_ERROR),
    )
    .optional(),
  tagIds: z
    .preprocess(
      splitCsv,
      z.array(UuidSchema).min(1).max(TAG_FILTER_MAX).refine(hasNoRepeats, NO_REPEATS_ERROR),
    )
    .optional(),
  origins: z
    .preprocess(
      splitCsv,
      z.array(PostOriginEnum).min(1).max(POST_ORIGINS.length).refine(hasNoRepeats, NO_REPEATS_ERROR),
    )
    .optional(),
};
export const LabelFilter = z.strictObject(labelFilterShape);
export type LabelFilterInput = z.infer<typeof LabelFilter>;

// ---------------------------------------------------------------------------------------------
// Respostas
// ---------------------------------------------------------------------------------------------

/** Linha de `GET categories` (CAT-01.1): todas, arquivadas incluídas, por nome. */
export interface CategoryItem {
  id: string;
  name: string;
  color: CategoryColor;
  archived: boolean;
  /** Posts não apagados (sem os modelos ocultos) com a categoria. */
  postCount: number;
}

export interface CategoryListResponse {
  items: CategoryItem[];
}

/** `DELETE categories/:categoryId` (CAT-01.3): quantos posts ficaram "Sem categoria". */
export interface CategoryDeleteResponse {
  postsCleared: number;
}

/** Linha de `GET tags` (CAT-02.1): todas, por nome. */
export interface TagItem {
  id: string;
  name: string;
  /** Posts não apagados (sem os modelos ocultos) com a tag. */
  postCount: number;
}

export interface TagListResponse {
  items: TagItem[];
}

/** `DELETE tags/:tagId` (CAT-02.2): de quantos posts a tag saiu. */
export interface TagDeleteResponse {
  postsCleared: number;
}

export interface LabelCategory {
  id: string;
  name: string;
  color: CategoryColor;
}

export interface LabelTag {
  id: string;
  name: string;
}

/** `POST tags/resolve`: as tags na ordem dos nomes pedidos, sem repetir. */
export interface TagResolveResponse {
  tags: LabelTag[];
}

/** Marcação de um post (respostas de posts, calendário, métricas e `PUT …/labels`). */
export interface PostLabels {
  category: LabelCategory | null;
  /** Por nome. */
  tags: LabelTag[];
}
