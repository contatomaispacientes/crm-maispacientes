import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import {
  notificationDetail,
  notificationHref,
  notificationTitle,
  type NotificationDto,
} from '@crmsociais/shared';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { notificationsApi, notificationsKeys } from './notifications-api';

/** "agora", "há 5 min", "há 3 h", "há 2 dias"; depois de uma semana, a data. */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return 'agora';
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `há ${days} ${days === 1 ? 'dia' : 'dias'}`;
  return formatDate(iso);
}

/** Marcar como lida invalida a contagem, o sino e a página (NOT-01.4). */
export function useMarkRead() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: notificationsApi.markRead,
    onSettled: () => client.invalidateQueries({ queryKey: notificationsKeys.all }),
  });
}

export function useMarkAllRead() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: notificationsApi.markAllRead,
    onSettled: () => client.invalidateQueries({ queryKey: notificationsKeys.all }),
  });
}

/**
 * Clique (ou Enter) marca como lida e leva ao destino (NOT-01.3). A navegação não espera a
 * resposta: a marca é só um efeito colateral.
 */
export function useOpenNotification(onOpen?: () => void) {
  const navigate = useNavigate();
  const markRead = useMarkRead();
  return (item: NotificationDto) => {
    if (!item.readAt) markRead.mutate(item.id);
    onOpen?.();
    void navigate(notificationHref(item.kind, item.locationId, item.data));
  };
}

/** Linha da lista: título, sub-conta, quando e o ponto de não lida (NOT-01.2). */
export function NotificationItem({
  item,
  onOpen,
  now,
}: {
  item: NotificationDto;
  onOpen: (item: NotificationDto) => void;
  now?: number;
}) {
  const unread = !item.readAt;
  const title = notificationTitle(item.kind, item.data);
  const detail = notificationDetail(item.kind, item.data);
  return (
    <button
      type="button"
      data-notification-item=""
      onClick={() => onOpen(item)}
      className={cn(
        'flex w-full items-start gap-3 rounded-md px-3 py-2.5 text-left transition-colors outline-none hover:bg-accent focus-visible:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/40',
        unread && 'bg-primary/5',
      )}
    >
      <span
        aria-hidden
        className={cn('mt-1.5 size-2 shrink-0 rounded-full', unread ? 'bg-primary' : 'bg-transparent')}
      />
      <span className="min-w-0 flex-1">
        <span className={cn('block break-words', unread ? 'font-semibold' : 'text-foreground/85')}>
          {title}
        </span>
        {detail && <span className="mt-0.5 line-clamp-2 block text-muted-foreground">“{detail}”</span>}
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
          {item.locationName} · <time dateTime={item.createdAt}>{relativeTime(item.createdAt, now)}</time>
        </span>
      </span>
      {unread && <span className="sr-only">(não lida)</span>}
    </button>
  );
}

/**
 * Setas para cima e para baixo movem o foco entre as notificações da lista (o Tab também passa
 * por elas).
 */
export function onListKeyDown(event: React.KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-notification-item]'),
  );
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  if (index === -1) return;
  event.preventDefault();
  const next = event.key === 'ArrowDown' ? Math.min(index + 1, items.length - 1) : Math.max(index - 1, 0);
  items[next]?.focus();
}
