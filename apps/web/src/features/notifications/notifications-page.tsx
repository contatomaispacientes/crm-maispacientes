import { useInfiniteQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { BellOff, CheckCheck } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState, LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { notificationsApi, notificationsKeys, PAGE_LIMIT } from './notifications-api';
import { NotificationItem, onListKeyDown, useMarkAllRead, useOpenNotification } from './notification-item';

const UNREAD_PARAM = 'nao-lidas';

/** Página "Notificações" (NOT-01.5): mais recentes primeiro, "Carregar mais" por cursor. */
export function NotificationsPage() {
  const [params, setParams] = useSearchParams();
  const unread = params.get(UNREAD_PARAM) === '1';
  const list = useInfiniteQuery({
    queryKey: notificationsKeys.page(unread),
    queryFn: ({ pageParam, signal }) =>
      notificationsApi.list({ cursor: pageParam, limit: PAGE_LIMIT, unread }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const markAll = useMarkAllRead();
  const open = useOpenNotification();
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];

  const setUnread = (value: boolean) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(UNREAD_PARAM, '1');
        else next.delete(UNREAD_PARAM);
        return next;
      },
      { replace: true },
    );

  return (
    <>
      <PageHeader
        title="Notificações"
        description="De todas as sub-contas que você acessa."
        actions={
          <Button variant="outline" disabled={markAll.isPending} onClick={() => markAll.mutate()}>
            <CheckCheck aria-hidden />
            Marcar todas como lidas
          </Button>
        }
      />

      <label className="mb-4 flex w-fit items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          role="switch"
          className="size-4 accent-primary"
          checked={unread}
          onChange={(event) => setUnread(event.target.checked)}
        />
        Só não lidas
      </label>

      <section aria-label="Lista de notificações" className="max-w-3xl rounded-lg border bg-card p-1.5">
        {list.isPending ? (
          <div className="px-3">
            <LoadingState rows={5} label="Carregando as notificações…" />
          </div>
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<BellOff aria-hidden className="size-6" />}
            title={unread ? 'Nenhuma notificação não lida' : 'Nenhuma notificação'}
            description={
              unread
                ? 'Você está em dia.'
                : 'Avisos de aprovação, publicação, conexões e relatórios aparecem aqui.'
            }
          />
        ) : (
          <>
            <ul onKeyDown={onListKeyDown} className="space-y-0.5">
              {items.map((item) => (
                <li key={item.id}>
                  <NotificationItem item={item} onOpen={open} />
                </li>
              ))}
            </ul>
            {list.hasNextPage && (
              <div className="flex justify-center border-t p-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={list.isFetchingNextPage}
                  onClick={() => void list.fetchNextPage()}
                >
                  {list.isFetchingNextPage ? 'Carregando…' : 'Carregar mais'}
                </Button>
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}
