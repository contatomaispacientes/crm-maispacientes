const TIME_ZONE = 'America/Sao_Paulo';
const CLEANUP_HOUR = 4;

const formatter = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
});

/** Dia local (`YYYY-MM-DD`) cuja limpeza já pode rodar, ou `null` antes das 04:00 (FND-09.5). */
export function cleanupDay(now: Date): string | null {
  const parts = Object.fromEntries(formatter.formatToParts(now).map((p) => [p.type, p.value]));
  return Number(parts.hour) >= CLEANUP_HOUR ? `${parts.year}-${parts.month}-${parts.day}` : null;
}
