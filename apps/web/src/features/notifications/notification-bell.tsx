import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Bell, CheckCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import {
  BELL_LIMIT,
  notificationsApi,
  notificationsKeys,
  UNREAD_COUNT_REFRESH_MS,
} from './notifications-api';
import { NotificationItem, onListKeyDown, useMarkAllRead, useOpenNotification } from './notification-item';

export const NOTIFICATIONS_PATH = '/notificacoes';

/** Selo: até "99+" (NOT-01.1). */
export const badgeText = (count: number) => (count > 99 ? '99+' : String(count));

export function bellLabel(count: number | undefined): string {
  if (count === undefined) return 'Notificações';
  if (count === 0) return 'Notificações, nenhuma não lida';
  if (count === 1) return 'Notificações, 1 não lida';
  if (count > 99) return 'Notificações, mais de 99 não lidas';
  return `Notificações, ${count} não lidas`;
}

/** Só com a aba visível: oculta, o sino não consulta (NOT-01.1). */
const refetchWhileVisible = () => (document.visibilityState === 'visible' ? UNREAD_COUNT_REFRESH_MS : false);

/**
 * Sino do topo (NOT-01.1 a NOT-01.4): contagem de não lidas a cada 60 s e ao voltar à aba; o
 * popover traz as 20 mais recentes de todas as sub-contas que a pessoa acessa.
 */
export function NotificationBell({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const count = useQuery({
    queryKey: notificationsKeys.unreadCount,
    queryFn: ({ signal }) => notificationsApi.unreadCount(signal),
    refetchInterval: refetchWhileVisible,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 0,
  });
  const unread = count.data?.count;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={bellLabel(unread)}
        className={cn(
          'relative grid size-10 place-items-center rounded-md transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40',
          className,
        )}
      >
        <Bell aria-hidden className="size-5" />
        {unread !== undefined && unread > 0 && (
          <span
            aria-hidden
            data-testid="notification-badge"
            className="absolute top-1 right-0.5 min-w-4.5 rounded-full bg-destructive px-1 text-center text-[0.6875rem] leading-4.5 font-semibold text-destructive-foreground tabular-nums"
          >
            {badgeText(unread)}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent align="end" aria-labelledby={titleId} className="w-[min(24rem,calc(100vw-1rem))] p-0">
        {open && <BellPanel titleId={titleId} unread={unread ?? 0} onClose={() => setOpen(false)} />}
      </PopoverContent>
    </Popover>
  );
}

function BellPanel({ titleId, unread, onClose }: { titleId: string; unread: number; onClose: () => void }) {
  const recent = useQuery({
    queryKey: notificationsKeys.recent,
    queryFn: ({ signal }) => notificationsApi.list({ limit: BELL_LIMIT }, signal),
    staleTime: 0,
  });
  const markAll = useMarkAllRead();
  const open = useOpenNotification(onClose);
  const items = recent.data?.items ?? [];

  return (
    <div>
      <div className="flex items-center justify-between gap-3 border-b px-3 py-2">
        <h2 id={titleId} className="font-semibold">
          Notificações
        </h2>
        <Button
          variant="ghost"
          size="sm"
          disabled={unread === 0 || markAll.isPending}
          onClick={() => markAll.mutate()}
        >
          <CheckCheck aria-hidden />
          Marcar todas como lidas
        </Button>
      </div>

      <div className="max-h-[min(28rem,70dvh)] overflow-y-auto p-1.5">
        {recent.isPending ? (
          <div role="status" className="space-y-3 p-2">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
            <span className="sr-only">Carregando…</span>
          </div>
        ) : recent.isError ? (
          <p role="alert" className="flex items-center justify-between gap-2 p-2 text-muted-foreground">
            Não deu para carregar.
            <Button variant="outline" size="sm" onClick={() => void recent.refetch()}>
              Tentar de novo
            </Button>
          </p>
        ) : items.length === 0 ? (
          <p className="px-2 py-8 text-center text-muted-foreground">Nenhuma notificação por aqui.</p>
        ) : (
          <ul aria-label="Últimas notificações" onKeyDown={onListKeyDown} className="space-y-0.5">
            {items.map((item) => (
              <li key={item.id}>
                <NotificationItem item={item} onOpen={open} />
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="border-t p-1.5">
        <Button asChild variant="ghost" size="sm" className="w-full">
          <Link to={NOTIFICATIONS_PATH} onClick={onClose}>
            Ver todas
          </Link>
        </Button>
      </div>
    </div>
  );
}
