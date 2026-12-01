/** Fuso padrão de uma sub-conta nova (FND-04.3). */
export const DEFAULT_TIMEZONE = 'America/Sao_Paulo';

let zones: ReadonlySet<string> | undefined;

/**
 * Aceita só identificadores IANA canônicos (lista do próprio runtime) e `UTC`.
 * Não usa `new Intl.DateTimeFormat(..., { timeZone })` porque ele aceita offsets
 * como "+03:00" e aliases que não queremos gravar.
 */
export function isValidIanaTimezone(value: string): boolean {
  zones ??= new Set(Intl.supportedValuesOf('timeZone'));
  return value === 'UTC' || zones.has(value);
}

function offsetMs(instant: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(instant)
      .map((part) => [part.type, Number(part.value)]),
  ) as Record<string, number>;
  const asUtc = Date.UTC(
    parts.year!,
    parts.month! - 1,
    parts.day!,
    parts.hour!,
    parts.minute!,
    parts.second!,
  );
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * Instante em que o dia `YYYY-MM-DD` (mais `plusDays`) começa no fuso. Vale também onde o horário
 * de verão pula a meia-noite: aí o dia começa na primeira hora que existe.
 */
export function startOfDayInTimeZone(date: string, timeZone: string, plusDays = 0): Date {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const midnightUtc = Date.UTC(year, month - 1, day + plusDays);
  const target = new Date(midnightUtc).getUTCDate();
  // O deslocamento pode mudar perto da meia-noite: tenta o de antes e o de depois da virada.
  const halfDay = 12 * 60 * 60 * 1000;
  const candidates = [midnightUtc - halfDay, midnightUtc + halfDay]
    .map((probe) => midnightUtc - offsetMs(probe, timeZone))
    .sort((a, b) => a - b);
  const localDay = (instant: number) => new Date(instant + offsetMs(instant, timeZone)).getUTCDate();
  return new Date(candidates.find((instant) => localDay(instant) === target) ?? candidates[1]!);
}
