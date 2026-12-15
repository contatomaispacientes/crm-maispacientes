import { Info } from 'lucide-react';
import {
  KPI_LABELS,
  KPI_TOOLTIPS,
  type Kpi,
  type KpiValue,
  type MetricsOverviewResponse,
} from '@crmsociais/shared';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { formatCount, formatDelta, formatRate, formatSigned } from './metrics-format';

/** Os 10 cartões (MET-04.2); Seguidores leva o crescimento junto. */
export const KPI_CARDS = [
  'posts',
  'reach',
  'views',
  'likes',
  'comments',
  'shares',
  'saves',
  'engagement',
  'engagementRate',
  'followers',
] as const satisfies readonly Kpi[];

const formatKpi = (kpi: Kpi, value: number | null) =>
  kpi === 'engagementRate' ? formatRate(value) : formatCount(value);

export function KpiCards({ kpis }: { kpis: MetricsOverviewResponse['kpis'] }) {
  return (
    <section aria-labelledby="kpis-title">
      <h2 id="kpis-title" className="sr-only">
        Indicadores
      </h2>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {KPI_CARDS.map((kpi) => (
          <KpiCard
            key={kpi}
            kpi={kpi}
            value={kpis[kpi]}
            extra={
              kpi === 'followers' ? (
                <span className="tabular">{formatSigned(kpis.followerGrowth.value)} no período</span>
              ) : null
            }
          />
        ))}
      </ul>
    </section>
  );
}

function KpiCard({ kpi, value, extra }: { kpi: Kpi; value: KpiValue; extra: React.ReactNode }) {
  const label = KPI_LABELS[kpi];
  return (
    <li data-testid={`kpi-${kpi}`} className="min-w-0 rounded-lg border bg-card p-3">
      <div className="flex items-start justify-between gap-1">
        <h3 className="text-xs font-medium text-muted-foreground">{label}</h3>
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={`Como é calculado: ${label}`}
              className="-m-1 rounded p-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              <Info aria-hidden className="size-3.5" />
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-64 p-3 text-sm">
            {KPI_TOOLTIPS[kpi]}
            {kpi === 'followers' && <p className="mt-2">{KPI_TOOLTIPS.followerGrowth}</p>}
          </PopoverContent>
        </Popover>
      </div>
      <p className="mt-1 text-xl font-semibold tracking-tight tabular" data-testid={`kpi-${kpi}-value`}>
        {formatKpi(kpi, value.value)}
      </p>
      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        <Delta value={value.deltaPct} />
        {extra}
      </p>
    </li>
  );
}

/** Verde para cima, vermelho para baixo, "—" sem base (MET-04.3). A seta repete o sinal. */
export function Delta({ value }: { value: number | null }) {
  const arrow = value === null || value === 0 ? '' : value > 0 ? '↑ ' : '↓ ';
  return (
    <span
      className={cn(
        'font-medium tabular',
        value !== null && value > 0 && 'text-success',
        value !== null && value < 0 && 'text-destructive',
      )}
      title="Variação contra o período anterior"
    >
      <span aria-hidden>{arrow}</span>
      {formatDelta(value)}
      <span className="sr-only"> contra o período anterior</span>
    </span>
  );
}

export function KpiSkeleton() {
  return (
    <div role="status" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {KPI_CARDS.map((kpi) => (
        <div key={kpi} className="space-y-2 rounded-lg border bg-card p-3">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-6 w-16" />
          <Skeleton className="h-3 w-12" />
        </div>
      ))}
      <span className="sr-only">Carregando indicadores…</span>
    </div>
  );
}
