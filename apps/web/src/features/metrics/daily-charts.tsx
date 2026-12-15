import { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from 'recharts';
import { METRIC_NETWORK_DAY_LABEL, type MetricsDay } from '@crmsociais/shared';
import { formatCalendarDate } from '@/features/posts/calendar/calendar-format';
import { cn } from '@/lib/utils';
import { formatCompact, formatCount, shortDate } from './metrics-format';

type BarMetric = 'posts' | 'engagement';
type LineMetric = 'followers' | 'accountReach' | 'accountViews';

const BAR_LABEL: Record<BarMetric, string> = { posts: 'Publicações', engagement: 'Engajamento' };
const LINE_LABEL: Record<LineMetric, string> = {
  followers: 'Seguidores',
  accountReach: 'Alcance da conta',
  accountViews: 'Visualizações da conta',
};
/**
 * O alcance e as visualizações diárias da conta vêm no dia da rede, não no fuso da sub-conta
 * (seção 2 das specs 04 e 10).
 */
const LINE_NOTE: Partial<Record<LineMetric, string>> = {
  accountReach: METRIC_NETWORK_DAY_LABEL,
  accountViews: METRIC_NETWORK_DAY_LABEL,
};

const AXIS = { fontSize: 11, fill: 'var(--muted-foreground)' };

/**
 * Série diária (MET-05). Dois gráficos de uma escala cada, em vez de um com dois eixos: barras de
 * publicações ou engajamento por dia e linha de seguidores, alcance ou visualizações da conta. Dia
 * sem foto, sem alcance ou sem visualizações fica como lacuna, sem interpolar (MET-05.2).
 */
export function DailyCharts({ days }: { days: MetricsDay[] }) {
  const [bar, setBar] = useState<BarMetric>('posts');
  const [line, setLine] = useState<LineMetric>('followers');
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <ChartCard
        title="Publicações por dia"
        options={BAR_LABEL}
        value={bar}
        onChange={setBar}
        groupLabel="Métrica das barras"
      >
        <BarChart data={days} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis
            dataKey="date"
            tickFormatter={shortDate}
            tick={AXIS}
            tickLine={false}
            axisLine={false}
            minTickGap={16}
          />
          <YAxis
            tick={AXIS}
            tickFormatter={formatCompact}
            tickLine={false}
            axisLine={false}
            width={40}
            allowDecimals={false}
          />
          <Tooltip
            cursor={{ fill: 'var(--accent)' }}
            content={(props) => (
              <DayTooltip active={props.active} payload={props.payload} metric={BAR_LABEL[bar]} />
            )}
          />
          <Bar
            dataKey={bar}
            name={BAR_LABEL[bar]}
            fill="var(--primary)"
            radius={[4, 4, 0, 0]}
            maxBarSize={28}
          />
        </BarChart>
      </ChartCard>
      <ChartCard
        title="Contas por dia"
        options={LINE_LABEL}
        value={line}
        onChange={setLine}
        groupLabel="Métrica da linha"
      >
        <LineChart data={days} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis
            dataKey="date"
            tickFormatter={shortDate}
            tick={AXIS}
            tickLine={false}
            axisLine={false}
            minTickGap={16}
          />
          <YAxis
            tick={AXIS}
            tickFormatter={formatCompact}
            tickLine={false}
            axisLine={false}
            width={40}
            allowDecimals={false}
            domain={['auto', 'auto']}
          />
          <Tooltip
            cursor={{ stroke: 'var(--muted-foreground)', strokeDasharray: '3 3' }}
            content={(props) => (
              <DayTooltip
                active={props.active}
                payload={props.payload}
                metric={LINE_LABEL[line]}
                note={LINE_NOTE[line]}
              />
            )}
          />
          <Line
            type="linear"
            dataKey={line}
            name={LINE_LABEL[line]}
            stroke="var(--primary)"
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 4, stroke: 'var(--card)', strokeWidth: 2 }}
            connectNulls={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ChartCard>
      <DailyTable days={days} />
    </div>
  );
}

function ChartCard<T extends string>({
  title,
  options,
  value,
  onChange,
  groupLabel,
  children,
}: {
  title: string;
  options: Record<T, string>;
  value: T;
  onChange: (value: T) => void;
  groupLabel: string;
  children: React.ReactElement;
}) {
  return (
    <section aria-label={title} className="rounded-lg border bg-card p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{options[value]}</h2>
        <div
          role="group"
          aria-label={groupLabel}
          className="inline-flex rounded-md border bg-secondary p-0.5"
        >
          {(Object.keys(options) as T[]).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={value === key}
              onClick={() => onChange(key)}
              className={cn(
                'rounded-[calc(var(--radius)-2px)] px-2.5 py-0.5 text-xs font-medium text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30',
                value === key ? 'bg-card text-foreground shadow-sm' : 'hover:text-foreground',
              )}
            >
              {options[key]}
            </button>
          ))}
        </div>
      </div>
      <div className="h-56" aria-hidden>
        <ResponsiveContainer width="100%" height="100%">
          {children}
        </ResponsiveContainer>
      </div>
    </section>
  );
}

function DayTooltip({
  active,
  payload,
  metric,
  note,
}: Pick<TooltipContentProps<number, string>, 'active' | 'payload'> & { metric: string; note?: string }) {
  const item = payload?.[0];
  if (!active || !item) return null;
  const day = item.payload as MetricsDay;
  const value = typeof item.value === 'number' ? item.value : null;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-md">
      <p className="font-medium">{formatCalendarDate(day.date)}</p>
      <p className="mt-0.5 tabular">
        {metric}: <span className="font-semibold">{formatCount(value)}</span>
      </p>
      {note && <p className="mt-0.5 text-muted-foreground">{note}</p>}
    </div>
  );
}

/** Os mesmos números em tabela, para leitor de tela e conferência (MET-05.1). */
function DailyTable({ days }: { days: MetricsDay[] }) {
  return (
    <details className="rounded-lg border bg-card px-3 py-2 text-sm lg:col-span-2">
      <summary className="cursor-pointer font-medium text-muted-foreground">
        Ver dados por dia em tabela
      </summary>
      <div className="mt-2 max-h-72 overflow-auto">
        <table className="w-full text-left text-xs">
          <caption className="sr-only">Série diária</caption>
          <thead className="text-muted-foreground">
            <tr>
              <th scope="col" className="py-1 pr-3 font-medium">
                Dia
              </th>
              <th scope="col" className="py-1 pr-3 text-right font-medium">
                Publicações
              </th>
              <th scope="col" className="py-1 pr-3 text-right font-medium">
                Engajamento
              </th>
              <th scope="col" className="py-1 pr-3 text-right font-medium">
                Seguidores
              </th>
              <th scope="col" className="py-1 pr-3 text-right font-medium">
                Alcance da conta
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                Visualizações da conta
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {days.map((day) => (
              <tr key={day.date}>
                <td className="py-1 pr-3">{formatCalendarDate(day.date)}</td>
                <td className="py-1 pr-3 text-right">{formatCount(day.posts)}</td>
                <td className="py-1 pr-3 text-right">{formatCount(day.engagement)}</td>
                <td className="py-1 pr-3 text-right">{formatCount(day.followers)}</td>
                <td className="py-1 pr-3 text-right">{formatCount(day.accountReach)}</td>
                <td className="py-1 text-right">{formatCount(day.accountViews)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        Alcance e visualizações da conta: {METRIC_NETWORK_DAY_LABEL}.
      </p>
    </details>
  );
}
