import { useEffect, useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ChevronDown, ChevronLeft, ChevronRight, Globe, Search, Upload, X } from 'lucide-react';
import {
  APPROVAL_FILTER_LABELS,
  APPROVAL_FILTERS,
  NO_CATEGORY,
  PLATFORM_LABELS,
  POST_ORIGIN_LABELS,
  POST_ORIGINS,
  POST_STATUSES,
  TAG_FILTER_MAX,
  SOCIAL_PLATFORMS,
  type ApprovalFilter,
  type CategoryItem,
  type PostOrigin,
  type PostStatus,
  type SocialAccountDto,
  type SocialPlatform,
  type TagItem,
} from '@crmsociais/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select } from '@/components/ui/select';
import { PlatformIcon } from '@/features/connections/platform-icon';
import { useCurrentLocation } from '@/features/location/location-context';
import { locationApprovalMode } from '@/features/approvals/location-mode';
import { CategoryDot, useCategories, useTags } from '@/features/labels/labels-ui';
import { useCan } from '@/lib/permissions';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { cn } from '@/lib/utils';
import { CollabFilterSelect } from '../collab';
import { POST_STATUS_LABEL } from '../post-labels';
import {
  CALENDAR_VIEWS,
  hasFilters,
  MAX_ACCOUNT_FILTER,
  VIEW_LABEL,
  type CalendarState,
  type CalendarView,
} from './calendar-url';

/** Espera da busca antes de ir à URL, e o mínimo de caracteres (CMP-03.2). */
export const SEARCH_DELAY_MS = 300;
export const SEARCH_MIN_LENGTH = 3;

/**
 * Barra do calendário (CMP-01.1, CMP-01.3, CMP-03): período, "Hoje", visão, filtros, busca,
 * "Limpar filtros" e o fuso da sub-conta sempre à vista.
 */
export function CalendarToolbar({
  state,
  title,
  timezoneText,
  accounts,
  searchKey,
  onChange,
  onShift,
  onToday,
  onClear,
}: {
  state: CalendarState;
  title: string;
  timezoneText: string;
  accounts: SocialAccountDto[];
  /** Muda ao limpar os filtros, para o campo de busca ficar vazio. */
  searchKey: number;
  onChange: (patch: Partial<CalendarState>) => void;
  onShift: (direction: 1 | -1) => void;
  onToday: () => void;
  onClear: () => void;
}) {
  const location = useCurrentLocation();
  const can = useCan();
  const approvalEnabled = locationApprovalMode(location) !== 'NONE';
  const locationId = location?.id ?? '';
  const categories = useCategories(locationId);
  const tags = useTags(locationId);
  return (
    <div className="space-y-3 border-b p-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon" onClick={() => onShift(-1)}>
            <ChevronLeft aria-hidden />
            <span className="sr-only">Período anterior</span>
          </Button>
          <Button variant="outline" size="icon" onClick={() => onShift(1)}>
            <ChevronRight aria-hidden />
            <span className="sr-only">Próximo período</span>
          </Button>
          <Button variant="outline" size="sm" className="ml-1" onClick={onToday}>
            Hoje
          </Button>
        </div>
        <h2 className="min-w-0 flex-1 text-base font-semibold tracking-tight" aria-live="polite">
          {title}
        </h2>
        <ViewSwitcher value={state.view} onChange={(view) => onChange({ view })} />
        {location && can('POSTS_EDIT') && (
          // Importação CSV (LOP-04): só para quem cria rascunhos.
          <Button asChild variant="outline" size="sm">
            <Link to={`/l/${location.id}/importar`}>
              <Upload aria-hidden />
              Importar CSV
            </Link>
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <CalendarSearch
          resetSignal={searchKey}
          value={state.q}
          onChange={(q) => {
            if (q !== state.q) onChange({ q });
          }}
        />
        <StatusFilter value={state.status} onChange={(status) => onChange({ status })} />
        <AccountsFilter
          accounts={accounts}
          value={state.accountIds}
          onChange={(accountIds) => onChange({ accountIds })}
        />
        <CategoryFilter
          categories={categories.data ?? []}
          value={state.categoryIds}
          onChange={(categoryIds) => onChange({ categoryIds })}
        />
        <TagFilter tags={tags.data ?? []} value={state.tagIds} onChange={(tagIds) => onChange({ tagIds })} />
        <OriginFilter value={state.origins} onChange={(origins) => onChange({ origins })} />
        <div className="w-full sm:w-44">
          <Select
            aria-label="Rede"
            value={state.platform ?? ''}
            onChange={(event) =>
              onChange({ platform: (event.target.value || null) as SocialPlatform | null })
            }
          >
            <option value="">Todas as redes</option>
            {SOCIAL_PLATFORMS.map((platform) => (
              <option key={platform} value={platform}>
                {PLATFORM_LABELS[platform]}
              </option>
            ))}
          </Select>
        </div>
        {(approvalEnabled || state.approval) && (
          // Filtro de aprovação (APR-02.5): some na sub-conta sem aprovação, a menos que já esteja na URL.
          <div className="w-full sm:w-52">
            <Select
              aria-label="Aprovação"
              value={state.approval ?? ''}
              onChange={(event) =>
                onChange({ approval: (event.target.value || null) as ApprovalFilter | null })
              }
            >
              <option value="">Qualquer aprovação</option>
              {APPROVAL_FILTERS.map((filter) => (
                <option key={filter} value={filter}>
                  {APPROVAL_FILTER_LABELS[filter]}
                </option>
              ))}
            </Select>
          </div>
        )}
        <CollabFilterSelect value={state.collab} onChange={(collab) => onChange({ collab })} />
        <Button variant="ghost" size="sm" disabled={!hasFilters(state)} onClick={onClear}>
          <X aria-hidden />
          Limpar filtros
        </Button>
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground sm:ml-auto">
          <Globe aria-hidden className="size-3.5" />
          {timezoneText}
        </p>
      </div>
    </div>
  );
}

function ViewSwitcher({ value, onChange }: { value: CalendarView; onChange: (view: CalendarView) => void }) {
  return (
    <div role="group" aria-label="Visão" className="inline-flex rounded-md border bg-secondary p-0.5">
      {CALENDAR_VIEWS.map((view) => (
        <button
          key={view}
          type="button"
          aria-pressed={value === view}
          onClick={() => onChange(view)}
          className={cn(
            'rounded-[calc(var(--radius)-2px)] px-3 py-1 text-sm font-medium text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30',
            value === view ? 'bg-card text-foreground shadow-sm' : 'hover:text-foreground',
          )}
        >
          {VIEW_LABEL[view]}
        </button>
      ))}
    </div>
  );
}

/**
 * Busca na legenda: espera a pausa na digitação e só filtra com 3 caracteres ou mais; com menos,
 * a URL fica sem busca (CMP-03.2).
 */
function CalendarSearch({
  value,
  resetSignal,
  onChange,
}: {
  value: string | null;
  resetSignal: number;
  onChange: (q: string | null) => void;
}) {
  const [text, setText] = useState(value ?? '');
  const debounced = useDebouncedValue(text.trim(), SEARCH_DELAY_MS);
  const hintId = useId();
  const short = text.trim().length > 0 && text.trim().length < SEARCH_MIN_LENGTH;

  // "Limpar filtros" esvazia o campo; a busca já saiu da URL.
  useEffect(() => {
    if (resetSignal > 0) setText('');
  }, [resetSignal]);

  useEffect(() => {
    onChange(debounced.length >= SEARCH_MIN_LENGTH ? debounced : null);
    // Só reage à pausa na digitação; `onChange` muda a cada render da barra.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  return (
    <div className="w-full sm:max-w-xs">
      <div className="relative">
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          aria-label="Buscar na legenda"
          aria-describedby={short ? hintId : undefined}
          placeholder="Buscar na legenda"
          maxLength={100}
          className="pl-9"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      {short && (
        <p id={hintId} className="mt-1 text-xs text-muted-foreground">
          Digite ao menos {SEARCH_MIN_LENGTH} caracteres para buscar.
        </p>
      )}
    </div>
  );
}

export function FilterButton({
  label,
  count,
  children,
}: {
  label: string;
  count: number;
  children: ReactNode;
}) {
  const name = count > 0 ? `${label}: ${count} ${count === 1 ? 'selecionado' : 'selecionados'}` : label;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          aria-label={name}
          className={cn(count > 0 && 'border-primary text-primary')}
        >
          {label}
          {count > 0 && (
            <span
              aria-hidden
              className="rounded-full bg-primary px-1.5 text-xs leading-5 text-primary-foreground tabular"
            >
              {count}
            </span>
          )}
          <ChevronDown aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label={`Filtrar por ${label.toLowerCase()}`}
        className="max-h-80 w-72 overflow-y-auto p-2"
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

export const toggle = <T,>(items: readonly T[], item: T) =>
  items.includes(item) ? items.filter((current) => current !== item) : [...items, item];

function StatusFilter({
  value,
  onChange,
}: {
  value: PostStatus[];
  onChange: (status: PostStatus[]) => void;
}) {
  return (
    <FilterButton label="Status" count={value.length}>
      <fieldset>
        <legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">Status do post</legend>
        {POST_STATUSES.map((status) => (
          <CheckRow
            key={status}
            checked={value.includes(status)}
            onChange={() => onChange(toggle(value, status))}
          >
            {POST_STATUS_LABEL[status].label}
          </CheckRow>
        ))}
      </fieldset>
    </FilterButton>
  );
}

function AccountsFilter({
  accounts,
  value,
  onChange,
}: {
  accounts: SocialAccountDto[];
  value: string[];
  onChange: (accountIds: string[]) => void;
}) {
  const full = value.length >= MAX_ACCOUNT_FILTER;
  return (
    <FilterButton label="Contas" count={value.length}>
      <fieldset>
        <legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">Contas de destino</legend>
        {accounts.length === 0 && (
          <p className="px-2 py-1.5 text-muted-foreground">Nenhuma conta conectada.</p>
        )}
        {accounts.map((account) => {
          const checked = value.includes(account.id);
          return (
            <CheckRow
              key={account.id}
              checked={checked}
              disabled={!checked && full}
              onChange={() => onChange(toggle(value, account.id))}
            >
              <AccountAvatar account={account} />
              <span className="min-w-0 flex-1 truncate">{account.name}</span>
              <span className="text-xs text-muted-foreground">{PLATFORM_LABELS[account.platform]}</span>
            </CheckRow>
          );
        })}
        {full && (
          <p className="px-2 pt-1 text-xs text-muted-foreground">
            Dá para filtrar até {MAX_ACCOUNT_FILTER} contas de uma vez.
          </p>
        )}
      </fieldset>
    </FilterButton>
  );
}

/**
 * Filtro de categorias (CAT-04.2): "Sem categoria" e todas as categorias, arquivadas incluídas
 * (CAT-01.2: a arquivada continua nos filtros).
 */
function CategoryFilter({
  categories,
  value,
  onChange,
}: {
  categories: CategoryItem[];
  value: string[];
  onChange: (categoryIds: string[]) => void;
}) {
  return (
    <FilterButton label="Categoria" count={value.length}>
      <fieldset>
        <legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">Categoria do post</legend>
        <CheckRow checked={value.includes(NO_CATEGORY)} onChange={() => onChange(toggle(value, NO_CATEGORY))}>
          <span className="text-muted-foreground">Sem categoria</span>
        </CheckRow>
        {categories.map((category) => (
          <CheckRow
            key={category.id}
            checked={value.includes(category.id)}
            onChange={() => onChange(toggle(value, category.id))}
          >
            <CategoryDot color={category.color} />
            <span className="min-w-0 flex-1 truncate">{category.name}</span>
            {category.archived && <span className="text-xs text-muted-foreground">Arquivada</span>}
          </CheckRow>
        ))}
      </fieldset>
    </FilterButton>
  );
}

/** Filtro de tags (CAT-04.2): o post entra se tiver qualquer uma das escolhidas. */
function TagFilter({
  tags,
  value,
  onChange,
}: {
  tags: TagItem[];
  value: string[];
  onChange: (tagIds: string[]) => void;
}) {
  const full = value.length >= TAG_FILTER_MAX;
  return (
    <FilterButton label="Tags" count={value.length}>
      <fieldset>
        <legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">
          Posts com qualquer uma das tags
        </legend>
        {tags.length === 0 && <p className="px-2 py-1.5 text-muted-foreground">Nenhuma tag criada.</p>}
        {tags.map((tag) => {
          const checked = value.includes(tag.id);
          return (
            <CheckRow
              key={tag.id}
              checked={checked}
              disabled={!checked && full}
              onChange={() => onChange(toggle(value, tag.id))}
            >
              <span className="min-w-0 flex-1 truncate">{tag.name}</span>
            </CheckRow>
          );
        })}
        {full && (
          <p className="px-2 pt-1 text-xs text-muted-foreground">
            Dá para filtrar até {TAG_FILTER_MAX} tags de uma vez.
          </p>
        )}
      </fieldset>
    </FilterButton>
  );
}

/** Filtro de origem (CAT-03.6, CAT-04.2). */
function OriginFilter({
  value,
  onChange,
}: {
  value: PostOrigin[];
  onChange: (origins: PostOrigin[]) => void;
}) {
  return (
    <FilterButton label="Origem" count={value.length}>
      <fieldset>
        <legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">Origem do post</legend>
        {POST_ORIGINS.map((origin) => (
          <CheckRow
            key={origin}
            checked={value.includes(origin)}
            onChange={() => onChange(toggle(value, origin))}
          >
            {POST_ORIGIN_LABELS[origin]}
          </CheckRow>
        ))}
      </fieldset>
    </FilterButton>
  );
}

export function AccountAvatar({ account }: { account: SocialAccountDto }) {
  return account.avatarUrl ? (
    <img src={account.avatarUrl} alt="" className="size-6 shrink-0 rounded-full object-cover" />
  ) : (
    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-secondary text-muted-foreground">
      <PlatformIcon platform={account.platform} className="size-3.5" />
    </span>
  );
}

export function CheckRow({
  checked,
  disabled,
  onChange,
  children,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
  children: ReactNode;
}) {
  return (
    <label
      className={cn(
        'flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent',
        disabled && 'cursor-not-allowed opacity-50',
      )}
    >
      <input
        type="checkbox"
        className="size-4 shrink-0 accent-[var(--primary)]"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
      {children}
    </label>
  );
}
