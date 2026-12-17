import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChartColumn, Info } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from 'recharts';
import {
  BREAKDOWN_DIMENSION_LABELS,
  BREAKDOWN_DIMENSIONS,
  BREAKDOWN_TAG_OVERLAP_NOTE,
  CATEGORY_COLOR_HEX,
  type BreakdownDimension,
  type MetricsBreakdownGroup,
  type MetricsBreakdownResponse,
} from '@crmsociais/shared';
import { EmptyState, ErrorState } from '@/components/states';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CategoryDot } from './label-filters';
import { metricsApi, metricsKeys, type MetricsFilters } from './metrics-api';
import { formatCount, formatRate } from './metrics-format';

/** Grupos no gráfico (os de maior taxa); a tabela traz todos. */
export const BREAKDOWN_CHART_MAX = 12;
/** Altura de cada faixa do gráfico de barras horizontais (barra ≤ 24 px + respiro). */
const ROW_HEIGHT = 36;
const AXIS = { fontSize: 11, fill: 'var(--muted-foreground)' };
const NO_KEY_FILL = 'var(--muted-foreground)';

const isDimension = (value: string): value is BreakdownDimension =>
  (BREAKDOWN_DIMENSIONS as readonly string[]).includes(value);

const truncate = (text: string, max = 22) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * "Desempenho por" (CAT-05.2, CAT-05.3): abas Categoria, Tag, Origem e Formato, cada uma com as
 * barras da taxa de engajamento e a tabela (grupo, posts, engajamento, taxa), ordenadas pela taxa
 * do servidor. Na aba Tag, um post conta em cada tag e a tela diz isso.
 */
export function PerformanceBreakdown({
  locationId,
  filters,
  enabled,
}: {
  locationId: string;
  filters: MetricsFilters;
  enabled: boolean;
}) {
  const [dimension, setDimension] = useState<BreakdownDimension>('CATEGORY');
  const query = useQuery({
    queryKey: metricsKeys.breakdown(locationId, filters, dimension),
    queryFn: ({ signal }) => metricsApi.breakdown(locationId, filters, dimension, signal),
    enabled,
    placeholderData: (previous) => (previous?.dimension === dimension ? previous : undefined),
  });

  return (
    <section aria-labelledby="breakdown-title" className="rounded-lg border bg-card">
      <h2 id="breakdown-title" className="px-3 pt-2.5 text-sm font-semibold">
        Desempenho por
      </h2>
      <Tabs value={dimension} onValueChange={(value) => isDimension(value) && setDimension(value)}>
        <TabsList aria-label="Dimensão do desempenho" className="px-2">
          {BREAKDOWN_DIMENSIONS.map((key) => (
            <TabsTrigger key={key} value={key} className="text-sm">
              {BREAKDOWN_DIMENSION_LABELS[key]}
            </TabsTrigger>
          ))}
        </TabsList>
        {BREAKDOWN_DIMENSIONS.map((key) => (
          <TabsContent key={key} value={key} className="p-3">
            {query.isError ? (
              <ErrorState error={query.error} onRetry={() => void query.refetch()} />
            ) : !query.data ? (
              <div role="status" className="space-y-3">
                <Skeleton className="h-48" />
                <Skeleton className="h-24" />
                <span className="sr-only">Carregando desempenho…</span>
              </div>
            ) : query.data.groups.length === 0 || query.data.total.posts === 0 ? (
              <EmptyState
                icon={<ChartColumn aria-hidden className="size-6" />}
                title="Nenhuma publicação no período"
                description="Escolha outro período ou outros filtros."
              />
            ) : (
              <BreakdownContent data={query.data} />
            )}
          </TabsContent>
        ))}
      </Tabs>
    </section>
  );
}

function barFill(dimension: BreakdownDimension, group: MetricsBreakdownGroup) {
  if (group.key === null) return NO_KEY_FILL;
  if (dimension === 'CATEGORY' && group.color) return CATEGORY_COLOR_HEX[group.color];
  return 'var(--primary)';
}

function BreakdownContent({ data }: { data: MetricsBreakdownResponse }) {
  const charted = data.groups
    .filter((group) => group.totals.engagementRate !== null)
    .slice(0, BREAKDOWN_CHART_MAX);
  const label = BREAKDOWN_DIMENSION_LABELS[data.dimension];
  return (
    <div className="space-y-3">
      {data.overlapping && (
        <p
          data-testid="breakdown-overlap-note"
          className="flex items-center gap-1.5 rounded-md bg-secondary px-3 py-2 text-xs text-muted-foreground"
        >
          <Info aria-hidden className="size-3.5 shrink-0" />
          {BREAKDOWN_TAG_OVERLAP_NOTE} A soma dos grupos pode passar do total.
        </p>
      )}
      {charted.length > 0 && (
        <figure>
          <figcaption className="mb-1 text-xs text-muted-foreground">
            Taxa de engajamento por {label.toLowerCase()}
            {data.groups.length > charted.length && ` (os ${charted.length} grupos de maior taxa)`}
          </figcaption>
          <div aria-hidden style={{ height: charted.length * ROW_HEIGHT + 16 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charted} layout="vertical" margin={{ top: 0, right: 48, bottom: 0, left: 0 }}>
                <CartesianGrid horizontal={false} stroke="var(--border)" />
                <XAxis type="number" hide domain={[0, 'dataMax']} />
                <YAxis
                  type="category"
                  dataKey="label"
                  tick={AXIS}
                  tickLine={false}
                  axisLine={false}
                  width={150}
                  tickFormatter={(value: string) => truncate(value)}
                />
                <Tooltip
                  cursor={{ fill: 'var(--accent)' }}
                  content={(props) => <GroupTooltip active={props.active} payload={props.payload} />}
                />
                <Bar
                  dataKey="totals.engagementRate"
                  name="Taxa de engajamento"
                  radius={[0, 4, 4, 0]}
                  maxBarSize={24}
                  isAnimationActive={false}
                >
                  {charted.map((group) => (
                    <Cell key={group.key ?? 'none'} fill={barFill(data.dimension, group)} />
                  ))}
                  <LabelList
                    dataKey="totals.engagementRate"
                    position="right"
                    formatter={(value: unknown) => formatRate(typeof value === 'number' ? value : null)}
                    style={{ fontSize: 11, fill: 'var(--foreground)' }}
                  />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </figure>
      )}
      <BreakdownTable data={data} label={label} />
    </div>
  );
}

function GroupTooltip({ active, payload }: Pick<TooltipContentProps<number, string>, 'active' | 'payload'>) {
  const item = payload?.[0];
  if (!active || !item) return null;
  const group = item.payload as MetricsBreakdownGroup;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-md">
      <p className="font-medium">{group.label}</p>
      <p className="mt-0.5 tabular">
        Taxa: <span className="font-semibold">{formatRate(group.totals.engagementRate)}</span>
      </p>
      <p className="tabular">
        {formatCount(group.totals.posts)} {group.totals.posts === 1 ? 'post' : 'posts'} · engajamento{' '}
        {formatCount(group.totals.engagement)}
      </p>
    </div>
  );
}

/** Os números em tabela (CAT-05.2), com o total do filtro, igual aos KPIs (CAT-05.3). */
function BreakdownTable({ data, label }: { data: MetricsBreakdownResponse; label: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Desempenho por {label.toLowerCase()}</caption>
        <thead className="border-b text-muted-foreground">
          <tr>
            <th scope="col" className="py-2 pr-3 text-xs font-medium">
              {label}
            </th>
            <th scope="col" className="px-3 py-2 text-right text-xs font-medium">
              Posts
            </th>
            <th scope="col" className="px-3 py-2 text-right text-xs font-medium">
              Engajamento
            </th>
            <th scope="col" className="py-2 pl-3 text-right text-xs font-medium">
              Taxa
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {data.groups.map((group) => (
            <tr key={group.key ?? 'none'}>
              <th scope="row" className="py-2 pr-3 font-normal">
                <span className="flex min-w-0 items-center gap-2">
                  {data.dimension === 'CATEGORY' && <CategoryDot color={group.color ?? null} />}
                  <span className="truncate">{group.label}</span>
                </span>
              </th>
              <td className="px-3 py-2 text-right tabular">{formatCount(group.totals.posts)}</td>
              <td className="px-3 py-2 text-right tabular">{formatCount(group.totals.engagement)}</td>
              <td className="py-2 pl-3 text-right tabular">{formatRate(group.totals.engagementRate)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot className="border-t-2 font-semibold">
          <tr data-testid="breakdown-total-row">
            <th scope="row" className="py-2 pr-3 text-left">
              {data.overlapping ? 'Total (cada post uma vez)' : 'Total'}
            </th>
            <td className="px-3 py-2 text-right tabular">{formatCount(data.total.posts)}</td>
            <td className="px-3 py-2 text-right tabular">{formatCount(data.total.engagement)}</td>
            <td className="py-2 pl-3 text-right tabular">{formatRate(data.total.engagementRate)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
