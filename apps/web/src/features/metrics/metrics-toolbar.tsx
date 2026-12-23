import { useId, useState } from 'react';
import { CalendarRange, ChevronDown, RefreshCw } from 'lucide-react';
import {
  METRIC_PLATFORMS,
  METRICS_MAX_RANGE_DAYS,
  METRICS_PRESET_DAYS,
  PLATFORM_LABELS,
  type CategoryItem,
  type SocialAccountDto,
  type TagItem,
} from '@crmsociais/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { PlatformIcon } from '@/features/connections/platform-icon';
import { AccountAvatar, CheckRow, FilterButton, toggle } from '@/features/posts/calendar/calendar-toolbar';
import { formatCalendarDate } from '@/features/posts/calendar/calendar-format';
import { CollabFilterSelect } from '@/features/posts/collab';
import { cn } from '@/lib/utils';
import { LabelFilters } from './label-filters';
import {
  activePreset,
  isValidRange,
  MAX_ACCOUNT_FILTER,
  presetRange,
  type MetricsState,
} from './metrics-url';

/**
 * Cabeçalho das estatísticas (MET-04.1, MET-03.1): presets de período e personalizado, contas,
 * redes, categoria, tags e origem (CAT-05.1) e o "Atualizado há X min".
 */
export function MetricsToolbar({
  state,
  today,
  accounts,
  categories,
  tags,
  updatedText,
  onChange,
}: {
  state: MetricsState;
  today: string;
  accounts: SocialAccountDto[];
  categories: CategoryItem[];
  tags: TagItem[];
  updatedText: string | null;
  onChange: (patch: Partial<MetricsState>) => void;
}) {
  const preset = activePreset(state, today, METRICS_PRESET_DAYS);
  return (
    <div className="flex flex-wrap items-center gap-2 border-b p-3">
      <div
        role="group"
        aria-label="Período"
        className="inline-flex flex-wrap rounded-md border bg-secondary p-0.5"
      >
        {METRICS_PRESET_DAYS.map((days) => (
          <button
            key={days}
            type="button"
            aria-pressed={preset === days}
            onClick={() => onChange(presetRange(days, today))}
            className={segmentClass(preset === days)}
          >
            {days} dias
          </button>
        ))}
        <CustomRange state={state} active={preset === null} onApply={(range) => onChange(range)} />
      </div>

      <FilterButton label="Contas" count={state.accountIds.length}>
        <fieldset>
          <legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">Contas</legend>
          {accounts.length === 0 && (
            <p className="px-2 py-1.5 text-muted-foreground">Nenhuma conta conectada.</p>
          )}
          {accounts.map((account) => {
            const checked = state.accountIds.includes(account.id);
            return (
              <CheckRow
                key={account.id}
                checked={checked}
                disabled={!checked && state.accountIds.length >= MAX_ACCOUNT_FILTER}
                onChange={() => onChange({ accountIds: toggle(state.accountIds, account.id) })}
              >
                <AccountAvatar account={account} />
                <span className="min-w-0 flex-1 truncate">{account.name}</span>
                <span className="text-xs text-muted-foreground">{PLATFORM_LABELS[account.platform]}</span>
              </CheckRow>
            );
          })}
        </fieldset>
      </FilterButton>

      <div role="group" aria-label="Redes" className="inline-flex rounded-md border bg-secondary p-0.5">
        {METRIC_PLATFORMS.map((platform) => {
          const pressed = state.platforms.includes(platform);
          return (
            <button
              key={platform}
              type="button"
              aria-pressed={pressed}
              onClick={() => onChange({ platforms: toggle(state.platforms, platform) })}
              className={cn(segmentClass(pressed), 'inline-flex items-center gap-1.5')}
            >
              <PlatformIcon platform={platform} className="size-3.5" />
              {PLATFORM_LABELS[platform]}
            </button>
          );
        })}
      </div>

      <LabelFilters state={state} categories={categories} tags={tags} onChange={onChange} />
      <CollabFilterSelect value={state.collab} onChange={(collab) => onChange({ collab })} />

      {updatedText && (
        <p className="flex w-full items-center gap-1.5 text-xs text-muted-foreground sm:ml-auto sm:w-auto">
          <RefreshCw aria-hidden className="size-3.5" />
          <span data-testid="metrics-updated">{updatedText}</span>
        </p>
      )}
    </div>
  );
}

const segmentClass = (active: boolean) =>
  cn(
    'rounded-[calc(var(--radius)-2px)] px-3 py-1 text-sm font-medium text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30',
    active ? 'bg-card text-foreground shadow-sm' : 'hover:text-foreground',
  );

/** Período personalizado de até 93 dias (MET-04.1). */
function CustomRange({
  state,
  active,
  onApply,
}: {
  state: MetricsState;
  active: boolean;
  onApply: (range: { from: string; to: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(state.from);
  const [to, setTo] = useState(state.to);
  const errorId = useId();
  const valid = Boolean(from && to) && isValidRange(from, to);
  const error =
    !from || !to
      ? null
      : from > to
        ? 'A data inicial precisa ser anterior à final.'
        : valid
          ? null
          : `O período pode ter no máximo ${METRICS_MAX_RANGE_DAYS} dias.`;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setFrom(state.from);
          setTo(state.to);
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-pressed={active}
          className={cn(segmentClass(active), 'inline-flex items-center gap-1.5')}
        >
          <CalendarRange aria-hidden className="size-3.5" />
          {active ? `${formatCalendarDate(state.from)} a ${formatCalendarDate(state.to)}` : 'Personalizado'}
          <ChevronDown aria-hidden className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label="Período personalizado" className="w-72 space-y-3 p-3">
        <label className="block space-y-1">
          <span className="text-xs font-medium text-muted-foreground">De</span>
          <Input type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Até</span>
          <Input
            type="date"
            value={to}
            aria-invalid={error !== null}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => setTo(event.target.value)}
          />
        </label>
        {error && (
          <p id={errorId} className="text-xs text-destructive">
            {error}
          </p>
        )}
        <Button
          size="sm"
          className="w-full"
          disabled={!valid}
          onClick={() => {
            onApply({ from, to });
            setOpen(false);
          }}
        >
          Aplicar
        </Button>
      </PopoverContent>
    </Popover>
  );
}
