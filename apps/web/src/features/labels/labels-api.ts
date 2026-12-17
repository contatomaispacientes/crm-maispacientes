import type {
  CategoryDeleteResponse,
  CategoryInput,
  CategoryItem,
  CategoryListResponse,
  CategoryUpdateInput,
  PostLabelsInput,
  TagDeleteResponse,
  TagInput,
  TagItem,
  TagListResponse,
  TagResolveResponse,
} from '@crmsociais/shared';
import { del, get, patch, post, put } from '@/lib/api';

const enc = encodeURIComponent;
const base = (locationId: string) => `/locations/${enc(locationId)}`;
const categories = (locationId: string) => `${base(locationId)}/categories`;
const tags = (locationId: string) => `${base(locationId)}/tags`;

/** Chamadas de categorias, tags e marcação dos posts (spec 12, seção 3.4). */
export const labelsApi = {
  listCategories: (locationId: string, signal?: AbortSignal) =>
    get<CategoryListResponse>(categories(locationId), undefined, signal),
  createCategory: (locationId: string, input: CategoryInput) =>
    post<CategoryItem>(categories(locationId), input),
  updateCategory: (locationId: string, categoryId: string, input: CategoryUpdateInput) =>
    patch<CategoryItem>(`${categories(locationId)}/${enc(categoryId)}`, input),
  deleteCategory: (locationId: string, categoryId: string) =>
    del<CategoryDeleteResponse>(`${categories(locationId)}/${enc(categoryId)}`),

  listTags: (locationId: string, signal?: AbortSignal) =>
    get<TagListResponse>(tags(locationId), undefined, signal),
  createTag: (locationId: string, input: TagInput) => post<TagItem>(tags(locationId), input),
  renameTag: (locationId: string, tagId: string, input: TagInput) =>
    patch<TagItem>(`${tags(locationId)}/${enc(tagId)}`, input),
  deleteTag: (locationId: string, tagId: string) =>
    del<TagDeleteResponse>(`${tags(locationId)}/${enc(tagId)}`),
  /** Tags com esses nomes, criando as que faltam (composer e "Adicionar tags"). */
  resolveTags: (locationId: string, names: string[]) =>
    post<TagResolveResponse>(`${tags(locationId)}/resolve`, { names }),

  /** Marcação do post, sem mexer na versão nem na aprovação (CAT-03.2). */
  setPostLabels: (locationId: string, postId: string, input: PostLabelsInput) =>
    put<unknown>(`${base(locationId)}/posts/${enc(postId)}/labels`, input),
  /** Marcação do item da fila: vale também para os posts futuros do item (CAT-03.3). */
  setQueueItemLabels: (locationId: string, queueId: string, itemId: string, input: PostLabelsInput) =>
    put<unknown>(`${base(locationId)}/queues/${enc(queueId)}/items/${enc(itemId)}/labels`, input),
};

/** Toda escrita em categorias ou tags invalida `all`: as contagens e as escolhas mudam juntas. */
export const labelsKeys = {
  all: (locationId: string) => ['labels', locationId] as const,
  categories: (locationId: string) => ['labels', locationId, 'categories'] as const,
  tags: (locationId: string) => ['labels', locationId, 'tags'] as const,
};
