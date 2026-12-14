import type {
  CreatePostBody,
  ListPostsQuery,
  Paginated,
  PostDetail,
  PostSummary,
  ResolveOverdueInput,
  ScheduleBodyInput,
  UpdatePostInput,
  z,
} from '@crmsociais/shared';
import { del, get, patch, post } from '@/lib/api';
import type { Query } from '@/lib/http';

const enc = encodeURIComponent;
const posts = (locationId: string) => `/locations/${enc(locationId)}/posts`;
const postPath = (locationId: string, postId: string) => `${posts(locationId)}/${enc(postId)}`;
const targetPath = (locationId: string, postId: string, targetId: string) =>
  `${postPath(locationId, postId)}/targets/${enc(targetId)}`;

/** Filtros da lista como a tela os guarda (antes dos padrões do servidor). */
export type PostsFilters = z.input<typeof ListPostsQuery>;
/** Corpo da criação antes dos padrões (`caption` e `mediaAssetIds` opcionais). */
export type CreatePostRequest = z.input<typeof CreatePostBody>;

const csv = (value: unknown): string | undefined => {
  const items = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return items.length > 0 ? items.join(',') : undefined;
};

/** `status` e `accountIds` vão como listas separadas por vírgula, que o `ListPostsQuery` aceita. */
export function postsQuery(filters: PostsFilters): Query {
  const { status, accountIds, ...rest } = filters;
  return { ...(rest as Query), status: csv(status), accountIds: csv(accountIds) };
}

/** Chamadas dos posts da sub-conta (spec 02, seção API). As telas são da spec 03. */
export const postsApi = {
  list: (locationId: string, filters: PostsFilters, signal?: AbortSignal) =>
    get<Paginated<PostSummary>>(posts(locationId), postsQuery(filters), signal),
  get: (locationId: string, postId: string, signal?: AbortSignal) =>
    get<PostDetail>(postPath(locationId, postId), undefined, signal),
  create: (locationId: string, input: CreatePostRequest) => post<PostDetail>(posts(locationId), input),
  update: (locationId: string, postId: string, input: UpdatePostInput) =>
    patch<PostDetail>(postPath(locationId, postId), input),
  schedule: (locationId: string, postId: string, input: ScheduleBodyInput) =>
    post<PostDetail>(`${postPath(locationId, postId)}/schedule`, input),
  cancel: (locationId: string, postId: string) => post<PostDetail>(`${postPath(locationId, postId)}/cancel`),
  remove: (locationId: string, postId: string) => del(postPath(locationId, postId)),
  retryTarget: (locationId: string, postId: string, targetId: string) =>
    post<PostDetail>(`${targetPath(locationId, postId, targetId)}/retry`),
  resolveTarget: (locationId: string, postId: string, targetId: string, input: ResolveOverdueInput) =>
    post<PostDetail>(`${targetPath(locationId, postId, targetId)}/resolve`, input),
};

/**
 * Chaves das consultas. Toda escrita invalida `all` (as listas da sub-conta) e o `detail` do post;
 * a contagem da desconexão também muda quando um post é agendado ou cancelado.
 */
export const postsKeys = {
  all: (locationId: string) => ['posts', locationId] as const,
  list: (locationId: string, filters: PostsFilters) => ['posts', locationId, filters] as const,
  detail: (locationId: string, postId: string) => ['post', locationId, postId] as const,
};
