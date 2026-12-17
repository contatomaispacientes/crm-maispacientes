import { useId, useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Pencil, Target } from 'lucide-react';
import {
  GOAL_METRIC_LABELS,
  GOAL_STATUS_LABELS,
  goalValueLabel,
  type GoalProgressItem,
  type GoalStatus,
} from '@crmsociais/shared';
import { EmptyState, ErrorState, LoadingState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { monthLabel } from '@/features/reports/report-months';
import { locationPath } from '@/layouts/navigation';
import { useCan } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { GOALS_SETTINGS_ANCHOR, goalMonths, goalsApi, goalsKeys } from './goals-api';

const STATUS_TONE: Record<GoalStatus, 'success' | 'warning' | 'neutral'> = {
  ACHIEVED: 'success',
  ON_TRACK: 'neutral',
  BEHIND: 'warning',
  NO_DATA: 'neutral',
};
const BAR_COLOR: Record<GoalStatus, string> = {
  ACHIEVED: 'bg-success',
  ON_TRACK: 'bg-primary',
  BEHIND: 'bg-warning',
  NO_DATA: 'bg-transparent',
};

const pct = (value: number, target: number) => Math.min(100, Math.max(0, (value / target) * 100));

/**
 * "Metas do mês" nas Estatísticas (MTA-02.2): progresso de cada meta no mês escolhido (o atual ou
 * um dos 12 anteriores, independente do período da barra). Sem metas, convida quem pode definir
 * (`REPORTS_MANAGE`) e some para os outros.
 */
export function GoalsCard({ locationId, today }: { locationId: string; today: string }) {
  const can = useCan();
  const canManage = can('REPORTS_MANAGE');
  const months = goalMonths(today);
  const [month, setMonth] = useState(months[0]!);
  const monthId = useId();
  const settingsHref = `${locationPath(locationId, 'configuracoes')}#${GOALS_SETTINGS_ANCHOR}`;

  const progress = useQuery({
    queryKey: goalsKeys.progress(locationId, month),
    queryFn: ({ signal }) => goalsApi.progress(locationId, month, signal),
    placeholderData: (previous) => previous,
  });

  const empty = progress.data?.goals.length === 0;
  if (empty && !canManage) return null;

  return (
    <section aria-labelledby="goals-title" className="rounded-lg border bg-card" data-testid="goals-card">
      <div className="flex flex-wrap items-end justify-between gap-2 border-b px-3 py-2.5">
        <div>
          <h2 id="goals-title" className="text-sm font-semibold">
            Metas do mês
          </h2>
          <p className="text-xs text-muted-foreground">
            Todas as redes juntas, com os mesmos números dos indicadores.
          </p>
        </div>
        {!empty && (
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-56 space-y-1">
              <label htmlFor={monthId} className="block text-xs font-medium">
                Mês das metas
              </label>
              <Select id={monthId} value={month} onChange={(event) => setMonth(event.target.value)}>
                {months.map((value, index) => (
                  <option key={value} value={value}>
                    {monthLabel(value)}
                    {index === 0 ? ' (até hoje)' : ''}
                  </option>
                ))}
              </Select>
            </div>
            {canManage && (
              <Button asChild variant="ghost" size="sm">
                <Link to={settingsHref}>
                  <Pencil aria-hidden />
                  Editar metas
                </Link>
              </Button>
            )}
          </div>
        )}
      </div>

      {progress.isPending ? (
        <div className="px-3">
          <LoadingState rows={2} label="Carregando as metas…" />
        </div>
      ) : progress.isError ? (
        <ErrorState error={progress.error} onRetry={() => void progress.refetch()} />
      ) : empty ? (
        <EmptyState
          icon={<Target aria-hidden className="size-6" />}
          title="Nenhuma meta definida"
          description="Defina metas mensais de posts, alcance, engajamento e seguidores para acompanhar o ritmo do mês."
          action={
            <Button asChild variant="outline">
              <Link to={settingsHref}>
                <Target aria-hidden />
                Definir metas
              </Link>
            </Button>
          }
        />
      ) : (
        <ul className="grid gap-4 p-3 sm:grid-cols-2" aria-busy={progress.isPlaceholderData || undefined}>
          {progress.data.goals.map((goal) => (
            <GoalRow key={goal.metric} goal={goal} closed={progress.data.closed} />
          ))}
        </ul>
      )}
    </section>
  );
}

function GoalRow({ goal, closed }: { goal: GoalProgressItem; closed: boolean }) {
  const label = GOAL_METRIC_LABELS[goal.metric];
  const target = goalValueLabel(goal.metric, goal.target);
  const current = goal.current === null ? '—' : goalValueLabel(goal.metric, goal.current);
  // A marca do esperado só aparece quando há ritmo (mês aberto e indicador que acumula).
  const showExpected = !closed && goal.expected < goal.target;
  const expectedPct = pct(goal.expected, goal.target);
  return (
    <li data-testid={`goal-${goal.metric}`} className="min-w-0 space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium">{label}</h3>
        <Badge tone={STATUS_TONE[goal.status]} data-testid={`goal-${goal.metric}-status`}>
          {GOAL_STATUS_LABELS[goal.status]}
        </Badge>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={goal.target}
        aria-valuenow={goal.current ?? undefined}
        aria-valuetext={goal.current === null ? 'Sem dados' : `${current} de ${target}`}
        className="relative h-2 rounded-full bg-secondary"
      >
        {goal.current !== null && (
          <div
            className={cn('h-full rounded-full', BAR_COLOR[goal.status])}
            style={{ width: `${pct(goal.current, goal.target)}%` }}
          />
        )}
        {showExpected && (
          <div
            aria-hidden
            data-testid={`goal-${goal.metric}-expected`}
            className="absolute -top-1 h-4 w-0.5 rounded bg-foreground/70"
            style={{ left: `calc(${expectedPct}% - 1px)` }}
          />
        )}
      </div>
      <p className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
        <span className="tabular" data-testid={`goal-${goal.metric}-value`}>
          <span className="font-medium text-foreground">{current}</span> de {target}
        </span>
        {showExpected && (
          <span className="tabular">Esperado até hoje: {goalValueLabel(goal.metric, goal.expected)}</span>
        )}
      </p>
    </li>
  );
}
