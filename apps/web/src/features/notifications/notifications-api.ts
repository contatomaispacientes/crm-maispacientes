import type {
  NotificationListResponse,
  NotificationPreferencesBodyInput,
  NotificationPreferencesDto,
  UnreadCountResponse,
} from '@crmsociais/shared';
import { get, post, put } from '@/lib/api';

/** NOT-01.1: a contagem do sino é consultada de novo a cada 60 s (com a aba visível). */
export const UNREAD_COUNT_REFRESH_MS = 60_000;
/** NOT-01.2: o sino mostra as 20 mais recentes. */
export const BELL_LIMIT = 20;
export const PAGE_LIMIT = 20;

/** Rotas de `/me` da spec 09 (seção 3.4): só as notificações de quem está logado. */
export const notificationsApi = {
  list: (query: { cursor?: string; limit?: number; unread?: boolean }, signal?: AbortSignal) =>
    get<NotificationListResponse>(
      '/me/notifications',
      { cursor: query.cursor, limit: query.limit, unread: query.unread ? true : undefined },
      signal,
    ),
  unreadCount: (signal?: AbortSignal) =>
    get<UnreadCountResponse>('/me/notifications/unread-count', undefined, signal),
  markRead: (id: string) => post<void>(`/me/notifications/${encodeURIComponent(id)}/read`),
  markAllRead: () => post<void>('/me/notifications/read-all'),
  preferences: (signal?: AbortSignal) =>
    get<NotificationPreferencesDto>('/me/notification-preferences', undefined, signal),
  savePreferences: (body: NotificationPreferencesBodyInput) =>
    put<NotificationPreferencesDto>('/me/notification-preferences', body),
};

/** Tudo sob `notifications` é invalidado junto ao marcar como lida (contagem, sino e página). */
export const notificationsKeys = {
  all: ['notifications'] as const,
  unreadCount: ['notifications', 'unread-count'] as const,
  recent: ['notifications', 'recent'] as const,
  page: (unread: boolean) => ['notifications', 'page', { unread }] as const,
  preferences: ['notification-preferences'] as const,
};
