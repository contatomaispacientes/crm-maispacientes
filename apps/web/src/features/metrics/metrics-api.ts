import type {
  MetricsDailyResponse,
  MetricsFilterInput,
  MetricsOverviewResponse,
  MetricsPostsQueryInput,
  MetricsPostsResponse,
} from '@crmsociais/shared';
import { get } from '@/lib/api';
import type { Query } from '@/lib/http';

const enc = encodeURIComponent;
const metrics = (locationId: string) => `/locations/${enc(locationId)}/metrics`;

/** Filtro comum das três rotas (MET-04.1), como a tela o monta. */
export type MetricsFilters = MetricsFilterInput;
/** Consulta da tabela de posts (MET-06.2). */
export type MetricsPostsFilters = Pick<MetricsPostsQueryInput, 'sort' | 'order' | 'page' | 'pageSize'> &
  MetricsFilters;

const csv = (items: readonly string[] | undefined) =>
  items && items.length > 0 ? items.join(',') : undefined;

/** Listas vão separadas por vírgula, como o `MetricsFilter` do shared aceita. */
export function metricsQuery(filters: MetricsFilters | MetricsPostsFilters): Query {
  const { accountIds, platforms, ...rest } = filters;
  return { ...(rest as Query), accountIds: csv(accountIds), platforms: csv(platforms) };
}

/** Rotas de métricas da sub-conta (spec 04, seção 4.6). */
export const metricsApi = {
  overview: (locationId: string, filters: MetricsFilters, signal?: AbortSignal) =>
    get<MetricsOverviewResponse>(`${metrics(locationId)}/overview`, metricsQuery(filters), signal),
  daily: (locationId: string, filters: MetricsFilters, signal?: AbortSignal) =>
    get<MetricsDailyResponse>(`${metrics(locationId)}/daily`, metricsQuery(filters), signal),
  posts: (locationId: string, filters: MetricsPostsFilters, signal?: AbortSignal) =>
    get<MetricsPostsResponse>(`${metrics(locationId)}/posts`, metricsQuery(filters), signal),
};

/** Chaves `['metrics', locationId, 'overview'|'daily'|'posts', filtros]` (seção 4.7). */
export const metricsKeys = {
  all: (locationId: string) => ['metrics', locationId] as const,
  overview: (locationId: string, filters: MetricsFilters) =>
    ['metrics', locationId, 'overview', filters] as const,
  daily: (locationId: string, filters: MetricsFilters) => ['metrics', locationId, 'daily', filters] as const,
  posts: (locationId: string, filters: MetricsPostsFilters) =>
    ['metrics', locationId, 'posts', filters] as const,
};
