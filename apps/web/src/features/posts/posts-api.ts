import type {
  BestTimesResponse,
  BulkBodyInput,
  BulkResult,
  CalendarQuery,
  CalendarResponse,
  ConflictsQueryInput,
  CreatePostBody,
  ListPostsQuery,
  PostConflict,
  PostIdsResponse,
  Paginated,
  PostDetail,
  PostSummary,
  ResolveOverdueInput,
  ScheduleBodyInput,
  SeriesEndInput,
  SeriesUpdateInput,
  UpdatePostInput,
  z,
} from '@crmsociais/shared';
import { del, get, patch, post, put } from '@/lib/api';
import type { Query } from '@/lib/http';

const enc = encodeURIComponent;
const posts = (locationId: string) => `/locations/${enc(locationId)}/posts`;
const postPath = (locationId: string, postId: string) => `${posts(locationId)}/${enc(postId)}`;
const seriesPath = (locationId: string, seriesId: string) =>
  `/locations/${enc(locationId)}/series/${enc(seriesId)}`;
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

/**
 * `status`, `accountIds` e os filtros de categoria, tag e origem (CAT-04.2) vão como listas
 * separadas por vírgula, que o `ListPostsQuery` e o `CalendarQuery` aceitam.
 */
export function postsQuery(filters: PostsFilters | CalendarFilters): Query {
  const { status, accountIds, categoryIds, tagIds, origins, ...rest } = filters;
  return {
    ...(rest as Query),
    status: csv(status),
    accountIds: csv(accountIds),
    categoryIds: csv(categoryIds),
    tagIds: csv(tagIds),
    origins: csv(origins),
  };
}

/** Consulta do calendário (CMP-01, CMP-03): intervalo de até 42 dias e os mesmos filtros da lista. */
export type CalendarFilters = z.input<typeof CalendarQuery>;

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
  // Spec 03 (design, API).
  calendar: (locationId: string, filters: CalendarFilters, signal?: AbortSignal) =>
    get<CalendarResponse>(`${posts(locationId)}/calendar`, postsQuery(filters), signal),
  /** Ids de "Selecionar todos os N" (CMP-10.1), com os mesmos filtros da lista. */
  ids: (locationId: string, filters: PostsFilters, signal?: AbortSignal) =>
    get<PostIdsResponse>(`${posts(locationId)}/ids`, postsQuery(filters), signal),
  /** Posts da mesma conta a menos de 60 min do horário (CMP-02.5). */
  conflicts: (locationId: string, query: ConflictsQueryInput, signal?: AbortSignal) =>
    get<PostConflict[]>(
      `${posts(locationId)}/conflicts`,
      { at: query.at, accountIds: csv(query.accountIds), excludePostId: query.excludePostId },
      signal,
    ),
  /** Adiar, cancelar ou apagar vários posts, post a post (CMP-10). */
  bulk: (locationId: string, input: BulkBodyInput) => post<BulkResult>(`${posts(locationId)}/bulk`, input),
  // Spec 06 (seções 3.3 e 3.4).
  /** Até 3 horários sugeridos para as contas e a base de cada uma (LOP-01.3, LOP-01.4). */
  bestTimes: (locationId: string, accountIds: readonly string[], signal?: AbortSignal) =>
    get<BestTimesResponse>(
      `/locations/${enc(locationId)}/best-times`,
      { accountIds: csv([...accountIds]) },
      signal,
    ),
  /** "Esta e as próximas": o conteúdo da ocorrência passa às seguintes (LOP-03.2). */
  updateSeries: (locationId: string, seriesId: string, input: SeriesUpdateInput) =>
    put<unknown>(seriesPath(locationId, seriesId), input),
  /** Encerra a repetição a partir da ocorrência (LOP-03.3). */
  endSeries: (locationId: string, seriesId: string, input: SeriesEndInput) =>
    post<unknown>(`${seriesPath(locationId, seriesId)}/end`, input),
};

/**
 * Chaves das consultas. Toda escrita invalida `all` (as listas da sub-conta) e o `detail` do post;
 * a contagem da desconexão também muda quando um post é agendado ou cancelado.
 */
export const postsKeys = {
  all: (locationId: string) => ['posts', locationId] as const,
  list: (locationId: string, filters: PostsFilters) => ['posts', locationId, filters] as const,
  calendar: (locationId: string, filters: CalendarFilters) =>
    ['posts', locationId, 'calendar', filters] as const,
  detail: (locationId: string, postId: string) => ['post', locationId, postId] as const,
  /** Dentro de `all`: agendar ou mover um post muda as horas ocupadas (LOP-01.3). */
  bestTimes: (locationId: string, accountIds: readonly string[]) =>
    ['posts', locationId, 'best-times', [...accountIds].sort()] as const,
};
