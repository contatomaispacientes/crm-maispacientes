import { localDate, zonedParts } from '@crmsociais/shared';
import { minuteLabel } from './calendar-format';
import type { CalendarSlot } from './month-view';

/** Horário padrão de um dia do Mês (CMP-08.2). */
export const MONTH_DEFAULT_MINUTE = 9 * 60;

/**
 * Dia e hora (`AAAA-MM-DD`, `HH:mm`) com que o composer abre a partir de um espaço vazio do
 * calendário, no fuso da sub-conta, ou `null` se o espaço já passou (CMP-08.3).
 * - Grade (Semana e Dia): o horário clicado; passado se começa antes do minuto seguinte ao atual.
 * - Mês: 09:00; hoje depois das 09:00, a próxima hora cheia; sem hora cheia restante, `null`.
 */
export function slotToComposer(
  slot: CalendarSlot,
  timeZone: string,
  now: number = Date.now(),
): { date: string; time: string } | null {
  const today = localDate(now, timeZone);
  if (slot.date < today) return null;
  const parts = zonedParts(new Date(now), timeZone);
  const nowMinute = parts.hour * 60 + parts.minute;
  const isToday = slot.date === today;

  let minute: number;
  if (slot.minute !== undefined) {
    if (isToday && slot.minute <= nowMinute) return null;
    minute = slot.minute;
  } else if (isToday && nowMinute >= MONTH_DEFAULT_MINUTE) {
    minute = (parts.hour + 1) * 60;
    if (minute >= 24 * 60) return null;
  } else {
    minute = MONTH_DEFAULT_MINUTE;
  }
  return { date: slot.date, time: minuteLabel(minute) };
}

/** `posts/novo?data=…&hora=…[&conta=…]` (CMP-08.1, CMP-08.2, CMP-08.4). */
export function composerHref(
  locationId: string,
  target: { date: string; time: string },
  accountId?: string,
): string {
  const params = new URLSearchParams({ data: target.date, hora: target.time });
  if (accountId) params.set('conta', accountId);
  return `/l/${locationId}/posts/novo?${params.toString()}`;
}
