import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { ArrowDown, ArrowUp, ChartColumn } from 'lucide-react';
import {
  AGENCY_OVERVIEW_PRESETS,
  type AgencyOverviewItem,
  type AgencyOverviewPreset,
  type KpiValue,
  localDate,
} from '@crmsociais/shared';
import { PageHeader } from '@/components/page-header';
import { EmptyState, QueryStates } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Table, TBody, Td, Th, THead } from '@/components/ui/table';
import { Delta } from '@/features/metrics/kpi-cards';
import { formatCount, formatRate } from '@/features/metrics/metrics-format';
import { metricsSearch, presetRange } from '@/features/metrics/metrics-url';
import { locationPath } from '@/layouts/navigation';
import { agencyApi } from '@/lib/agency-api';
import { pick, useListParams } from '@/lib/list-params';
import { cn } from '@/lib/utils';

const SORTS = ['nome', 'publicados', 'alcance', 'taxa', 'alertas'] as const;
type Sort = (typeof SORTS)[number];
const DEFAULTS = { periodo: '30', ordem: 'nome', dir: 'asc' };

/** Quantos alertas a sub-conta tem (REL-01.4): cada tipo conta uma vez. */
export const alertCount = (item: AgencyOverviewItem) =>
  Number(item.alerts.noScheduled) + Number(item.alerts.needsReauth > 0) + Number(item.alerts.staleMetrics);

const SORT_VALUE: Record<Sort, (item: AgencyOverviewItem) => string | number | null> = {
  nome: (item) => item.name.toLocaleLowerCase('pt-BR'),
  publicados: (item) => item.kpis.posts.value,
  alcance: (item) => item.kpis.reach.value,
  taxa: (item) => item.kpis.engagementRate.value,
  alertas: alertCount,
};

/** Ordena; valor ausente ("—") fica sempre no fim, nos dois sentidos. */
function sortItems(items: AgencyOverviewItem[], sort: Sort, dir: 'asc' | 'desc') {
  const value = SORT_VALUE[sort];
  const sign = dir === 'asc' ? 1 : -1;
  return [...items].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va === null || vb === null) {
      if (va === vb) return a.name.localeCompare(b.name, 'pt-BR');
      return va === null ? 1 : -1;
    }
    const diff = typeof va === 'string' ? va.localeCompare(String(vb), 'pt-BR') : va - (vb as number);
    return diff !== 0 ? diff * sign : a.name.localeCompare(b.name, 'pt-BR');
  });
}

/** Estatísticas da sub-conta com o mesmo período, no fuso dela (REL-01.5). */
export function statisticsLink(item: Pick<AgencyOverviewItem, 'locationId' | 'timezone'>, days: number) {
  const range = presetRange(days, localDate(Date.now(), item.timezone));
  const search = metricsSearch({
    ...range,
    accountIds: [],
    platforms: [],
    categoryIds: [],
    tagIds: [],
    collab: null,
    origins: [],
    sort: 'publishedAt',
    order: 'desc',
    page: 1,
  });
  return `${locationPath(item.locationId, 'estatisticas')}?${search.toString()}`;
}

/** Visão da agência (REL-01): KPIs e alertas de todas as sub-contas que a pessoa acessa. */
export function OverviewPage() {
  const { params, update } = useListParams();
  const navigate = useNavigate();
  const preset: AgencyOverviewPreset = pick(params.get('periodo'), AGENCY_OVERVIEW_PRESETS, '30');
  const sort: Sort = pick(params.get('ordem'), SORTS, 'nome');
  const dir = pick(params.get('dir'), ['asc', 'desc'] as const, 'asc');
  const onlyAlerts = params.get('alertas') === '1';

  const query = useQuery({
    queryKey: ['agency-overview', preset],
    queryFn: ({ signal }) => agencyApi.agencyOverview({ preset }, signal),
    placeholderData: (previous) => previous,
  });

  const rows = useMemo(() => {
    const items = query.data?.items ?? [];
    return sortItems(onlyAlerts ? items.filter((item) => alertCount(item) > 0) : items, sort, dir);
  }, [query.data, onlyAlerts, sort, dir]);

  const changeSort = (next: Sort) => {
    // Primeiro clique: nome em ordem alfabética; números e alertas do maior para o menor.
    const nextDir = next === sort ? (dir === 'asc' ? 'desc' : 'asc') : next === 'nome' ? 'asc' : 'desc';
    update({ ordem: next, dir: nextDir }, DEFAULTS);
  };

  return (
    <>
      <PageHeader
        title="Visão geral"
        description="Publicações, alcance e engajamento de cada sub-conta, com a variação contra o período anterior."
      />
      <div className="rounded-lg border bg-card">
        <div className="flex flex-wrap items-center gap-3 border-b p-3">
          <div role="group" aria-label="Período" className="inline-flex rounded-md border bg-secondary p-0.5">
            {AGENCY_OVERVIEW_PRESETS.map((days) => (
              <button
                key={days}
                type="button"
                aria-pressed={preset === days}
                onClick={() => update({ periodo: days }, DEFAULTS)}
                className={cn(
                  'rounded-[calc(var(--radius)-2px)] px-3 py-1 text-sm font-medium text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30',
                  preset === days ? 'bg-card text-foreground shadow-sm' : 'hover:text-foreground',
                )}
              >
                {days} dias
              </button>
            ))}
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              role="switch"
              checked={onlyAlerts}
              onChange={(event) => update({ alertas: event.target.checked ? '1' : undefined })}
              className="size-4 accent-primary"
            />
            Só com alertas
          </label>
        </div>
        <QueryStates
          query={query}
          isEmpty={(data) => data.items.length === 0}
          empty={
            <EmptyState
              icon={<ChartColumn aria-hidden className="size-6" />}
              title="Nenhuma sub-conta para mostrar"
              description="Você ainda não tem acesso às estatísticas de nenhuma sub-conta ativa."
            />
          }
        >
          {() =>
            rows.length === 0 ? (
              <EmptyState
                icon={<ChartColumn aria-hidden className="size-6" />}
                title="Nenhuma sub-conta com alertas"
                description="Tudo em dia: nenhuma sub-conta tem alertas neste momento."
              />
            ) : (
              <Table>
                <caption className="sr-only">Sub-contas com indicadores do período</caption>
                <THead>
                  <tr>
                    <SortTh label="Sub-conta" value="nome" sort={sort} dir={dir} onSort={changeSort} />
                    <SortTh
                      label="Publicados"
                      value="publicados"
                      sort={sort}
                      dir={dir}
                      onSort={changeSort}
                      numeric
                    />
                    <SortTh
                      label="Alcance"
                      value="alcance"
                      sort={sort}
                      dir={dir}
                      onSort={changeSort}
                      numeric
                    />
                    <Th className="text-right">Engajamento</Th>
                    <SortTh
                      label="Taxa de engajamento"
                      value="taxa"
                      sort={sort}
                      dir={dir}
                      onSort={changeSort}
                      numeric
                    />
                    <SortTh label="Alertas" value="alertas" sort={sort} dir={dir} onSort={changeSort} />
                  </tr>
                </THead>
                <TBody>
                  {rows.map((item) => {
                    const href = statisticsLink(item, Number(preset));
                    return (
                      <tr
                        key={item.locationId}
                        data-testid={`overview-row-${item.locationId}`}
                        className="cursor-pointer hover:bg-secondary/50"
                        onClick={() => void navigate(href)}
                      >
                        <Td className="font-medium">
                          <Link
                            to={href}
                            className="hover:underline"
                            onClick={(event) => event.stopPropagation()}
                          >
                            {item.name}
                          </Link>
                        </Td>
                        <MetricTd value={item.kpis.posts} format={formatCount} />
                        <MetricTd value={item.kpis.reach} format={formatCount} />
                        <MetricTd value={item.kpis.engagement} format={formatCount} />
                        <MetricTd value={item.kpis.engagementRate} format={formatRate} />
                        <Td>
                          <AlertBadges item={item} />
                        </Td>
                      </tr>
                    );
                  })}
                </TBody>
              </Table>
            )
          }
        </QueryStates>
      </div>
    </>
  );
}

function SortTh({
  label,
  value,
  sort,
  dir,
  onSort,
  numeric = false,
}: {
  label: string;
  value: Sort;
  sort: Sort;
  dir: 'asc' | 'desc';
  onSort: (value: Sort) => void;
  numeric?: boolean;
}) {
  const active = sort === value;
  const Icon = dir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <Th
      aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
      className={numeric ? 'text-right' : undefined}
    >
      <button
        type="button"
        onClick={() => onSort(value)}
        className="inline-flex items-center gap-1 rounded outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30"
      >
        {label}
        {active && <Icon aria-hidden className="size-3" />}
      </button>
    </Th>
  );
}

function MetricTd({ value, format }: { value: KpiValue; format: (value: number | null) => string }) {
  return (
    <Td className="text-right">
      <div className="font-medium tabular">{format(value.value)}</div>
      <div className="text-xs text-muted-foreground">
        <Delta value={value.deltaPct} />
      </div>
    </Td>
  );
}

function AlertBadges({ item }: { item: AgencyOverviewItem }) {
  const { noScheduled, needsReauth, staleMetrics } = item.alerts;
  if (!noScheduled && needsReauth === 0 && !staleMetrics)
    return <span className="text-xs text-muted-foreground">Nenhum</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {noScheduled && <Badge tone="warning">Sem posts agendados nos próximos 7 dias</Badge>}
      {needsReauth > 0 && (
        <Badge tone="warning">
          {needsReauth === 1 ? '1 conta precisa reconectar' : `${needsReauth} contas precisam reconectar`}
        </Badge>
      )}
      {staleMetrics && <Badge tone="warning">Estatísticas paradas</Badge>}
    </div>
  );
}
