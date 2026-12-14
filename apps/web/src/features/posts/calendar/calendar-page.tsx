import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, X } from 'lucide-react';
import { DEFAULT_TIMEZONE, localDate } from '@crmsociais/shared';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { EmptyState, QueryStates } from '@/components/states';
import { Button } from '@/components/ui/button';
import { connectionsApi, connectionsKeys } from '@/features/connections/connections-api';
import { useCurrentLocation } from '@/features/location/location-context';
import { useSession } from '@/lib/auth';
import { useCan } from '@/lib/permissions';
import { postsApi, postsKeys, type PostsFilters } from '../posts-api';
import { periodTitle, timezoneLabel } from './calendar-format';
import { BulkListView } from './bulk-list';
import { CalendarToolbar } from './calendar-toolbar';
import {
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

export const LIST_PAGE_SIZE = 50;

/**
 * Calendário da sub-conta (CMP-01, CMP-03). O estado inteiro vive na URL; sem visão na URL, abre a
 * última usada neste navegador. Até a tarefa 10, Mês, Semana e Dia mostram a Lista do período.
 */
export function CalendarPage() {
  const location = useCurrentLocation();
  const { user } = useSession();
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const [searchKey, setSearchKey] = useState(0);

  const locationId = location?.id ?? '';
  const timeZone = location?.timezone ?? DEFAULT_TIMEZONE;
  const userId = user?.id;
  const today = localDate(Date.now(), timeZone);
  const lastView = useMemo(() => readLastView(userId), [userId]);
  const state = readCalendarUrl(params, { today, fallbackView: lastView ?? undefined });
  const period = calendarPeriod(state.view, state.date);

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

  const filters: PostsFilters = {
    from: period.from,
    to: period.to,
    ...(state.status.length > 0 && { status: state.status }),
    ...(state.accountIds.length > 0 && { accountIds: state.accountIds }),
    ...(state.platform && { platform: state.platform }),
    ...(state.q && { q: state.q }),
    page: state.page,
    pageSize: LIST_PAGE_SIZE,
  };
  const query = useQuery({
    queryKey: postsKeys.list(locationId, filters),
    queryFn: ({ signal }) => postsApi.list(locationId, filters, signal),
    enabled: Boolean(locationId),
    placeholderData: (previous) => previous,
  });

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
              {state.view === 'lista' && can('POSTS_PUBLISH') ? (
                <BulkListView
                  locationId={locationId}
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
      </section>
    </>
  );
}
