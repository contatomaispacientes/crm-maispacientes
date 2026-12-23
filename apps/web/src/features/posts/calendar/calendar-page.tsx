import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, Info, X } from 'lucide-react';
import { CALENDAR_MAX_ITEMS, DEFAULT_TIMEZONE, localDate } from '@crmsociais/shared';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { EmptyState, ErrorState, QueryStates } from '@/components/states';
import { Button } from '@/components/ui/button';
import { connectionsApi, connectionsKeys } from '@/features/connections/connections-api';
import { useKnownLabelIds } from '@/features/labels/labels-ui';
import { useCurrentLocation } from '@/features/location/location-context';
import { useSession } from '@/lib/auth';
import { useCan } from '@/lib/permissions';
import { postsApi, postsKeys, type CalendarFilters, type PostsFilters } from '../posts-api';
import { periodTitle, timezoneLabel } from './calendar-format';
import { BulkListView } from './bulk-list';
import { CalendarDnd } from './calendar-dnd';
import { composerHref, slotToComposer } from './create-slot';
import { CalendarToolbar } from './calendar-toolbar';
import {
  calendarDates,
  calendarPeriod,
  calendarSearch,
  clearFilters,
  hasFilters,
  readCalendarUrl,
  readLastView,
  saveLastView,
  shiftPeriod,
  type CalendarState,
} from './calendar-url';
import { ListView } from './list-view';
import { MonthView, type CalendarSlot } from './month-view';
import { TimeGridView } from './time-grid-view';

export const LIST_PAGE_SIZE = 50;
/** O calendário se atualiza sozinho a cada minuto e ao voltar o foco para a aba. */
export const CALENDAR_REFRESH_MS = 60_000;

/**
 * Calendário da sub-conta (CMP-01, CMP-02, CMP-03). O estado inteiro vive na URL; sem visão na URL,
 * abre a última usada neste navegador. Mês, Semana e Dia consultam `GET /posts/calendar`; a Lista,
 * `GET /posts` paginado.
 */
export function CalendarPage() {
  const location = useCurrentLocation();
  const { user } = useSession();
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const [searchKey, setSearchKey] = useState(0);
  const navigate = useNavigate();

  const locationId = location?.id ?? '';
  const timeZone = location?.timezone ?? DEFAULT_TIMEZONE;
  const userId = user?.id;
  const today = localDate(Date.now(), timeZone);
  const lastView = useMemo(() => readLastView(userId), [userId]);
  const state = readCalendarUrl(params, { today, fallbackView: lastView ?? undefined });
  const period = calendarPeriod(state.view, state.date);
  const gridView = state.view === 'lista' ? null : state.view;
  const dates = useMemo(() => (gridView ? calendarDates(gridView, state.date) : []), [gridView, state.date]);

  useEffect(() => {
    if (userId) saveLastView(userId, state.view);
  }, [userId, state.view]);

  /** Qualquer mudança que não seja de página volta para a primeira. */
  const update = (patch: Partial<CalendarState>) =>
    setParams(calendarSearch({ ...state, page: 1, ...patch }), { replace: true });

  const accountsQuery = useQuery({
    queryKey: connectionsKeys.accounts(locationId),
    queryFn: ({ signal }) => connectionsApi.listAccounts(locationId, signal),
    enabled: Boolean(locationId) && can('SOCIAL_ACCOUNTS_VIEW'),
  });
  const accounts = useMemo(() => accountsQuery.data ?? [], [accountsQuery.data]);
  const accountsById = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts]);

  // Ids de categoria e tag da URL que não existem mais saem dela antes de consultar (CAT-06.2).
  const labels = useKnownLabelIds(locationId, state.categoryIds, state.tagIds);
  const labelsStaleKey = labels.stale ? `${labels.categoryIds.join(',')}|${labels.tagIds.join(',')}` : '';
  useEffect(() => {
    if (labelsStaleKey) update({ categoryIds: labels.categoryIds, tagIds: labels.tagIds });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reage só a uma limpeza nova
  }, [labelsStaleKey]);
  const labelsReady = labels.ready && !labels.stale;

  const shared = {
    ...(state.status.length > 0 && { status: state.status }),
    ...(state.accountIds.length > 0 && { accountIds: state.accountIds }),
    ...(state.platform && { platform: state.platform }),
    ...(state.approval && { approval: state.approval }),
    ...(state.collab && { collab: state.collab }),
    ...(state.q && { q: state.q }),
    ...(labels.categoryIds.length > 0 && { categoryIds: labels.categoryIds }),
    ...(labels.tagIds.length > 0 && { tagIds: labels.tagIds }),
    ...(state.origins.length > 0 && { origins: state.origins }),
  };
  const filters: PostsFilters = {
    from: period.from,
    to: period.to,
    ...shared,
    page: state.page,
    pageSize: LIST_PAGE_SIZE,
  };
  const query = useQuery({
    queryKey: postsKeys.list(locationId, filters),
    queryFn: ({ signal }) => postsApi.list(locationId, filters, signal),
    enabled: Boolean(locationId) && gridView === null && labelsReady,
    placeholderData: (previous) => previous,
  });

  // A grade consulta as datas que mostra: no Mês, as 6 semanas inteiras.
  const calendarFilters: CalendarFilters = {
    from: dates[0] ?? period.from,
    to: dates.at(-1) ?? period.to,
    ...shared,
  };
  const calendarQuery = useQuery({
    queryKey: postsKeys.calendar(locationId, calendarFilters),
    queryFn: ({ signal }) => postsApi.calendar(locationId, calendarFilters, signal),
    enabled: Boolean(locationId) && gridView !== null && labelsReady,
    refetchInterval: CALENDAR_REFRESH_MS,
    refetchOnWindowFocus: true,
  });
  const postHref = (postId: string) => `/l/${locationId}/posts/${postId}`;

  /**
   * Clique ou Enter num espaço vazio abre o composer naquele dia e hora (CMP-08.1, CMP-08.2), com a
   * conta do filtro quando há só uma (CMP-08.4). Espaço no passado não reage (CMP-08.3); sem
   * `POSTS_EDIT` (VIEWER) não há a ação (CMP-08.5).
   */
  const onActivateEmpty = can('POSTS_EDIT')
    ? (slot: CalendarSlot) => {
        const target = slotToComposer(slot, timeZone);
        if (!target) return;
        const accountId = state.accountIds.length === 1 ? state.accountIds[0] : undefined;
        void navigate(composerHref(locationId, target, accountId));
      }
    : undefined;

  const filtered = hasFilters(state);
  const onClear = () => {
    setSearchKey((key) => key + 1);
    setParams(calendarSearch(clearFilters(state)), { replace: true });
  };

  return (
    <>
      <PageHeader title="Calendário" />
      <section aria-label="Calendário de posts" className="rounded-lg border bg-card">
        <CalendarToolbar
          state={state}
          title={periodTitle(state.view, period.from, period.to)}
          timezoneText={timezoneLabel(timeZone)}
          accounts={accounts}
          searchKey={searchKey}
          onChange={update}
          onShift={(direction) => update({ date: shiftPeriod(state.view, state.date, direction) })}
          onToday={() => update({ date: today })}
          onClear={onClear}
        />
        {gridView ? (
          calendarQuery.isError ? (
            <ErrorState error={calendarQuery.error} onRetry={() => void calendarQuery.refetch()} />
          ) : (
            <CalendarDnd>
              {calendarQuery.isPending && (
                <p role="status" className="border-t px-4 py-2 text-sm text-muted-foreground">
                  Carregando…
                </p>
              )}
              {calendarQuery.data?.truncated && (
                <p
                  role="status"
                  className="flex items-center gap-2 border-t bg-warning-soft px-4 py-2 text-sm text-warning"
                >
                  <Info aria-hidden className="size-4 shrink-0" />
                  {`Há mais de ${CALENDAR_MAX_ITEMS.toLocaleString('pt-BR')} posts neste período. Use os filtros.`}
                </p>
              )}
              {calendarQuery.data?.items.length === 0 && (
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-4 py-2 text-sm text-muted-foreground">
                  {filtered ? 'Nenhum post do período atende aos filtros.' : 'Nenhum post neste período.'}
                  {filtered && (
                    <Button variant="link" size="sm" className="h-auto p-0" onClick={onClear}>
                      Limpar filtros
                    </Button>
                  )}
                </p>
              )}
              {gridView === 'mes' ? (
                <MonthView
                  key={dates[0]}
                  dates={dates}
                  month={state.date.slice(0, 7)}
                  items={calendarQuery.data?.items ?? []}
                  days={calendarQuery.data?.days ?? []}
                  timeZone={timeZone}
                  accounts={accountsById}
                  today={today}
                  postHref={postHref}
                  onActivateEmpty={onActivateEmpty}
                />
              ) : (
                <TimeGridView
                  key={`${gridView}:${dates[0]}`}
                  dates={dates}
                  items={calendarQuery.data?.items ?? []}
                  days={calendarQuery.data?.days ?? []}
                  timeZone={timeZone}
                  accounts={accountsById}
                  today={today}
                  postHref={postHref}
                  onActivateEmpty={onActivateEmpty}
                />
              )}
            </CalendarDnd>
          )
        ) : (
          <QueryStates
            query={query}
            isEmpty={(data) => data.items.length === 0}
            empty={
              <EmptyState
                icon={<CalendarDays aria-hidden className="size-6" />}
                title={filtered ? 'Nenhum post encontrado' : 'Nenhum post neste período'}
                description={
                  filtered
                    ? 'Nenhum post do período atende aos filtros.'
                    : 'Os posts agendados para o período aparecem aqui.'
                }
                action={
                  filtered ? (
                    <Button variant="outline" onClick={onClear}>
                      <X aria-hidden />
                      Limpar filtros
                    </Button>
                  ) : undefined
                }
              />
            }
          >
            {(data) => (
              <>
                {can('POSTS_EDIT') ? (
                  <BulkListView
                    locationId={locationId}
                    canPublish={can('POSTS_PUBLISH')}
                    posts={data.items}
                    total={data.total}
                    filters={filters}
                    timeZone={timeZone}
                    accounts={accountsById}
                  />
                ) : (
                  <ListView posts={data.items} timeZone={timeZone} accounts={accountsById} />
                )}
                <Pagination
                  page={data.page}
                  pageSize={data.pageSize}
                  total={data.total}
                  onChange={(page) => update({ page })}
                />
              </>
            )}
          </QueryStates>
        )}
      </section>
    </>
  );
}
