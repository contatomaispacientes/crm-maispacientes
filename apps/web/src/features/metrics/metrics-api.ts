import type {
  BreakdownDimension,
  CategoryListResponse,
  MetricsBreakdownResponse,
  MetricsDailyResponse,
  MetricsFilterInput,
  MetricsOverviewResponse,
  MetricsPostsQueryInput,
  MetricsPostsResponse,
  TagListResponse,
} from '@crmsociais/shared';
import { get } from '@/lib/api';
import { downloadFile } from '@/lib/download';
import type { Query } from '@/lib/http';

const enc = encodeURIComponent;
const metrics = (locationId: string) => `/locations/${enc(locationId)}/metrics`;

/** Filtro comum das três rotas (MET-04.1), como a tela o monta. */
export type MetricsFilters = MetricsFilterInput;
/** Consulta da tabela de posts (MET-06.2). */
export type MetricsPostsFilters = Pick<MetricsPostsQueryInput, 'sort' | 'order' | 'page' | 'pageSize'> &
  MetricsFilters;
/** Filtros do CSV (REL-02.1): os da tabela, sem paginação. */
export type MetricsExportFilters = Pick<MetricsPostsQueryInput, 'sort' | 'order'> & MetricsFilters;

const csv = (items: readonly string[] | undefined) =>
  items && items.length > 0 ? items.join(',') : undefined;

/** Listas vão separadas por vírgula, como o `MetricsFilter` do shared aceita. */
export function metricsQuery(filters: MetricsFilters | MetricsPostsFilters | MetricsExportFilters): Query {
  const { accountIds, platforms, categoryIds, tagIds, origins, ...rest } = filters;
  return {
    ...(rest as Query),
    accountIds: csv(accountIds),
    platforms: csv(platforms),
    categoryIds: csv(categoryIds),
    tagIds: csv(tagIds),
    origins: csv(origins),
  };
}

/** Rotas de métricas da sub-conta (spec 04, seção 4.6). */
export const metricsApi = {
  overview: (locationId: string, filters: MetricsFilters, signal?: AbortSignal) =>
    get<MetricsOverviewResponse>(`${metrics(locationId)}/overview`, metricsQuery(filters), signal),
  daily: (locationId: string, filters: MetricsFilters, signal?: AbortSignal) =>
    get<MetricsDailyResponse>(`${metrics(locationId)}/daily`, metricsQuery(filters), signal),
  posts: (locationId: string, filters: MetricsPostsFilters, signal?: AbortSignal) =>
    get<MetricsPostsResponse>(`${metrics(locationId)}/posts`, metricsQuery(filters), signal),
  /** "Desempenho por" (CAT-05.2): grupos da dimensão com o mesmo filtro dos KPIs. */
  breakdown: (
    locationId: string,
    filters: MetricsFilters,
    dimension: BreakdownDimension,
    signal?: AbortSignal,
  ) =>
    get<MetricsBreakdownResponse>(
      `${metrics(locationId)}/breakdown`,
      { ...metricsQuery(filters), dimension },
      signal,
    ),
  /** Categorias e tags da sub-conta para os filtros (spec 12, seção 3.4). */
  categories: (locationId: string, signal?: AbortSignal) =>
    get<CategoryListResponse>(`/locations/${enc(locationId)}/categories`, undefined, signal),
  tags: (locationId: string, signal?: AbortSignal) =>
    get<TagListResponse>(`/locations/${enc(locationId)}/tags`, undefined, signal),
  /** REL-02.1: baixa o CSV; devolve o nome do arquivo. */
  exportCsv: (locationId: string, filters: MetricsExportFilters) =>
    downloadFile(
      `${metrics(locationId)}/posts.csv`,
      metricsQuery(filters),
      `estatisticas-${filters.from}-${filters.to}.csv`,
    ),
};

/** Chaves `['metrics', locationId, 'overview'|'daily'|'posts', filtros]` (seção 4.7). */
export const metricsKeys = {
  all: (locationId: string) => ['metrics', locationId] as const,
  overview: (locationId: string, filters: MetricsFilters) =>
    ['metrics', locationId, 'overview', filters] as const,
  daily: (locationId: string, filters: MetricsFilters) => ['metrics', locationId, 'daily', filters] as const,
  posts: (locationId: string, filters: MetricsPostsFilters) =>
    ['metrics', locationId, 'posts', filters] as const,
  breakdown: (locationId: string, filters: MetricsFilters, dimension: BreakdownDimension) =>
    ['metrics', locationId, 'breakdown', dimension, filters] as const,
  categories: (locationId: string) => ['metrics', locationId, 'categories'] as const,
  tags: (locationId: string) => ['metrics', locationId, 'tags'] as const,
};
