const TIME_ZONE = 'America/Sao_Paulo';
const CLEANUP_HOUR = 4;
/** Verificação diária das contas conectadas (design da spec 01, "Jobs e eventos"). */
const SOCIAL_HEALTH_HOUR = 5;

const formatter = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
});

/** Dia local (`YYYY-MM-DD`) de São Paulo cuja rotina já pode rodar, ou `null` antes de `hour`. */
export function localDayFrom(now: Date, hour: number): string | null {
  const parts = Object.fromEntries(formatter.formatToParts(now).map((p) => [p.type, p.value]));
  return Number(parts.hour) >= hour ? `${parts.year}-${parts.month}-${parts.day}` : null;
}

/** Dia da limpeza de uploads, a partir das 04:00 (FND-09.5). */
export const cleanupDay = (now: Date) => localDayFrom(now, CLEANUP_HOUR);

/** Dia da verificação das contas, a partir das 05:00 (CON-05.5). */
export const socialHealthDay = (now: Date) => localDayFrom(now, SOCIAL_HEALTH_HOUR);

/** Limpeza das notificações com mais de 90 dias, a partir das 03:00 (NOT-01.7). */
const NOTIFICATIONS_CLEANUP_HOUR = 3;
export const notificationsCleanupDay = (now: Date) => localDayFrom(now, NOTIFICATIONS_CLEANUP_HOUR);
