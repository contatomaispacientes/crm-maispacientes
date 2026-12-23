import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ChartColumn, Link2 } from 'lucide-react';
import {
  DEFAULT_TIMEZONE,
  localDate,
  METRIC_PLATFORMS,
  NATIVE_POSTS_METRICS_NOTE,
  type MetricPlatform,
  type MetricsSort,
} from '@crmsociais/shared';
import { Notice } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { EmptyState, ErrorState, LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { connectionsApi, connectionsKeys } from '@/features/connections/connections-api';
import { GoalsCard } from '@/features/goals/goals-card';
import { useKnownLabelIds } from '@/features/labels/labels-ui';
import { useCurrentLocation } from '@/features/location/location-context';
import { ReportSection } from '@/features/reports/report-section';
import { locationPath } from '@/layouts/navigation';
import { DailyCharts } from './daily-charts';
import { ExportCsvButton } from './export-csv-button';
import { FreshnessAlerts } from './freshness-alerts';
import { KpiCards, KpiSkeleton } from './kpi-cards';
import { metricsApi, metricsKeys, type MetricsFilters, type MetricsPostsFilters } from './metrics-api';
import { updatedAgo } from './metrics-format';
import { MetricsToolbar } from './metrics-toolbar';
import { metricsSearch, readMetricsUrl, type MetricsState } from './metrics-url';
import { PerformanceBreakdown } from './performance-breakdown';
import { PostsTable } from './posts-table';
import { TopPosts } from './top-posts';

export const POSTS_PAGE_SIZE = 25;
export const TOP_POSTS = 5;
/** "Atualizado há X min" se recalcula a cada minuto (seção 4.7). */
export const NOW_TICK_MS = 60_000;

const isMetricPlatform = (platform: string): platform is MetricPlatform =>
  (METRIC_PLATFORMS as readonly string[]).includes(platform);

function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/**
 * Estatísticas da sub-conta (spec 04, seção 4.7): filtros na URL, KPIs com comparação, série
 * diária, Top 5 e tabela com total. KPIs, Top 5 e tabela vêm da mesma base no servidor (MET-07.1).
 */
export function StatisticsPage() {
  const location = useCurrentLocation();
  const [params, setParams] = useSearchParams();
  const now = useNow(NOW_TICK_MS);

  const locationId = location?.id ?? '';
  const timeZone = location?.timezone ?? DEFAULT_TIMEZONE;
  const today = localDate(now, timeZone);
  const state = readMetricsUrl(params, today);
  const accountsHref = locationPath(locationId, 'contas');

  /** Qualquer mudança que não seja de página volta para a primeira. */
  const update = (patch: Partial<MetricsState>) =>
    setParams(metricsSearch({ ...state, page: 1, ...patch }), { replace: true });

  const accountsQuery = useQuery({
    queryKey: connectionsKeys.accounts(locationId),
    queryFn: ({ signal }) => connectionsApi.listAccounts(locationId, signal),
    enabled: Boolean(locationId),
  });
  const accounts = useMemo(
    () => (accountsQuery.data ?? []).filter((account) => isMetricPlatform(account.platform)),
    [accountsQuery.data],
  );
  const accountsById = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts]);
  const noAccounts = accountsQuery.isSuccess && accounts.length === 0;

  // Listas dos filtros de categoria e tag (CAT-05.1), as mesmas da tela "Categorias e tags". Ids
  // da URL que não existem mais saem dela antes de consultar (CAT-06.2).
  const labels = useKnownLabelIds(locationId, state.categoryIds, state.tagIds);
  const labelsStaleKey = labels.stale ? `${labels.categoryIds.join(',')}|${labels.tagIds.join(',')}` : '';
  useEffect(() => {
    if (labelsStaleKey) update({ categoryIds: labels.categoryIds, tagIds: labels.tagIds });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reage só a uma limpeza nova
  }, [labelsStaleKey]);

  const filters: MetricsFilters = {
    from: state.from,
    to: state.to,
    ...(state.accountIds.length > 0 && { accountIds: state.accountIds }),
    ...(state.platforms.length > 0 && { platforms: state.platforms }),
    ...(labels.categoryIds.length > 0 && { categoryIds: labels.categoryIds }),
    ...(labels.tagIds.length > 0 && { tagIds: labels.tagIds }),
    ...(state.origins.length > 0 && { origins: state.origins }),
    ...(state.collab && { collab: state.collab }),
  };
  const postsFilters: MetricsPostsFilters = {
    ...filters,
    sort: state.sort,
    order: state.order,
    page: state.page,
    pageSize: POSTS_PAGE_SIZE,
  };
  const topFilters: MetricsPostsFilters = {
    ...filters,
    sort: 'engagement',
    order: 'desc',
    page: 1,
    pageSize: TOP_POSTS,
  };
  // Espera a lista de contas: sem conta de rede com métricas, nada a consultar.
  const enabled =
    Boolean(locationId) && !accountsQuery.isPending && !noAccounts && labels.ready && !labels.stale;

  const overview = useQuery({
    queryKey: metricsKeys.overview(locationId, filters),
    queryFn: ({ signal }) => metricsApi.overview(locationId, filters, signal),
    enabled,
    placeholderData: (previous) => previous,
  });
  const daily = useQuery({
    queryKey: metricsKeys.daily(locationId, filters),
    queryFn: ({ signal }) => metricsApi.daily(locationId, filters, signal),
    enabled,
    placeholderData: (previous) => previous,
  });
  const top = useQuery({
    queryKey: metricsKeys.posts(locationId, topFilters),
    queryFn: ({ signal }) => metricsApi.posts(locationId, topFilters, signal),
    enabled,
    placeholderData: (previous) => previous,
  });
  const posts = useQuery({
    queryKey: metricsKeys.posts(locationId, postsFilters),
    queryFn: ({ signal }) => metricsApi.posts(locationId, postsFilters, signal),
    enabled,
    placeholderData: (previous) => previous,
  });

  // Nota dos posts importados da rede (HIS-03.3, seção 4.5) quando aparecem no período.
  const hasNative = [...(top.data?.items ?? []), ...(posts.data?.items ?? [])].some(
    (item) => item.origin === 'NATIVE',
  );

  const onSort = (sort: MetricsSort) =>
    update({ sort, order: sort === state.sort && state.order === 'desc' ? 'asc' : 'desc' });

  if (noAccounts) {
    return (
      <>
        <PageHeader title="Estatísticas" />
        <section className="rounded-lg border bg-card">
          <EmptyState
            icon={<ChartColumn aria-hidden className="size-6" />}
            title="Conecte uma rede social para ver estatísticas"
            description="As métricas dos posts publicados pelo sistema aparecem aqui depois da conexão."
            action={
              <Button asChild variant="outline">
                <Link to={accountsHref}>
                  <Link2 aria-hidden />
                  Ir para Contas
                </Link>
              </Button>
            }
          />
        </section>
      </>
    );
  }

  const updatedText = overview.data ? updatedAgo(overview.data.freshness.oldestSuccessAt, now) : null;

  return (
    <>
      <PageHeader
        title="Estatísticas"
        actions={
          <ExportCsvButton
            locationId={locationId}
            filters={{ ...filters, sort: state.sort, order: state.order }}
          />
        }
      />
      <div className="space-y-4">
        <section aria-label="Filtros" className="rounded-lg border bg-card">
          <MetricsToolbar
            state={state}
            today={today}
            accounts={accounts}
            categories={labels.categories.data ?? []}
            tags={labels.tags.data ?? []}
            updatedText={updatedText}
            onChange={update}
          />
        </section>

        {overview.isError ? (
          <section className="rounded-lg border bg-card">
            <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
          </section>
        ) : overview.data ? (
          <>
            <FreshnessAlerts accounts={overview.data.freshness.accounts} accountsHref={accountsHref} />
            <KpiCards kpis={overview.data.kpis} />
          </>
        ) : (
          <KpiSkeleton />
        )}

        <GoalsCard locationId={locationId} today={today} />

        {daily.isError ? (
          <section className="rounded-lg border bg-card">
            <ErrorState error={daily.error} onRetry={() => void daily.refetch()} />
          </section>
        ) : daily.data ? (
          <DailyCharts days={daily.data.days} />
        ) : (
          <div role="status" className="grid gap-4 lg:grid-cols-2">
            <Skeleton className="h-72" />
            <Skeleton className="h-72" />
            <span className="sr-only">Carregando série diária…</span>
          </div>
        )}

        {hasNative && <Notice>{NATIVE_POSTS_METRICS_NOTE}.</Notice>}

        <PerformanceBreakdown locationId={locationId} filters={filters} enabled={enabled} />

        {top.data && <TopPosts items={top.data.items} locationId={locationId} />}

        <section aria-labelledby="metrics-posts-title" className="rounded-lg border bg-card">
          <h2 id="metrics-posts-title" className="border-b px-3 py-2.5 text-sm font-semibold">
            Posts publicados
          </h2>
          {posts.isPending ? (
            <div className="px-3">
              <LoadingState rows={5} />
            </div>
          ) : posts.isError || !posts.data ? (
            <ErrorState error={posts.error} onRetry={() => void posts.refetch()} />
          ) : posts.data.total === 0 ? (
            <EmptyState
              icon={<ChartColumn aria-hidden className="size-6" />}
              title="Nenhuma publicação no período"
              description="Escolha outro período ou outros filtros."
            />
          ) : (
            <>
              <PostsTable
                items={posts.data.items}
                totals={posts.data.totals}
                sort={state.sort}
                order={state.order}
                timeZone={timeZone}
                accounts={accountsById}
                onSort={onSort}
                locationId={locationId}
              />
              <Pagination
                page={state.page}
                pageSize={POSTS_PAGE_SIZE}
                total={posts.data.total}
                onChange={(page) => setParams(metricsSearch({ ...state, page }), { replace: true })}
              />
            </>
          )}
        </section>

        <ReportSection locationId={locationId} timeZone={timeZone} today={today} />
      </div>
    </>
  );
}
