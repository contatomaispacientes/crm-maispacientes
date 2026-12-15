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

/** Criar um `Intl.DateTimeFormat` custa caro; um por fuso basta (o melhor horário chama milhares de vezes). */
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterOf(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

function offsetMs(instant: number, timeZone: string): number {
  const parts = Object.fromEntries(
    formatterOf(timeZone)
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

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Data e hora de parede num fuso (horas 0–23, mês 1–12, `weekday` 0 = domingo). */
export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

/** Data e hora de parede no fuso para um instante (CMP-01.3). */
export function zonedParts(instant: Date | number, timeZone: string): ZonedParts {
  const ms = typeof instant === 'number' ? instant : instant.getTime();
  const local = new Date(ms + offsetMs(ms, timeZone));
  return {
    year: local.getUTCFullYear(),
    month: local.getUTCMonth() + 1,
    day: local.getUTCDate(),
    hour: local.getUTCHours(),
    minute: local.getUTCMinutes(),
    weekday: local.getUTCDay(),
  };
}

export type WallTime = Pick<ZonedParts, 'year' | 'month' | 'day' | 'hour' | 'minute'>;

/**
 * Instante da data e hora de parede no fuso. Na virada do horário de verão, um horário que não
 * existe (o relógio pula) vira o primeiro minuto válido depois; um que se repete fica com o primeiro.
 */
export function fromZonedParts(wall: WallTime, timeZone: string): Date {
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  const halfDay = DAY_MS / 2;
  const candidates = [
    ...new Set([asUtc - halfDay, asUtc + halfDay].map((probe) => asUtc - offsetMs(probe, timeZone))),
  ].sort((a, b) => a - b);
  const matches = (instant: number) => {
    const parts = zonedParts(instant, timeZone);
    return (
      parts.year === wall.year &&
      parts.month === wall.month &&
      parts.day === wall.day &&
      parts.hour === wall.hour &&
      parts.minute === wall.minute
    );
  };
  const valid = candidates.find(matches);
  if (valid !== undefined) return new Date(valid);

  // Horário pulado: a virada fica entre os dois candidatos; o primeiro minuto com o deslocamento
  // novo é o primeiro horário válido depois do pedido.
  let low = candidates[0]!;
  let high = candidates[candidates.length - 1]!;
  const before = offsetMs(low, timeZone);
  while (high - low > MINUTE_MS) {
    const mid = low + Math.floor((high - low) / 2 / MINUTE_MS) * MINUTE_MS;
    if (offsetMs(mid, timeZone) === before) low = mid;
    else high = mid;
  }
  return new Date(high);
}

/** `YYYY-MM-DD` do instante no fuso. */
export function localDate(instant: Date | number, timeZone: string): string {
  const { year, month, day } = zonedParts(instant, timeZone);
  return isoDate(year, month, day);
}

function isoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseIsoDate(date: string): [number, number, number] {
  return date.split('-').map(Number) as [number, number, number];
}

/** Soma dias a uma data `YYYY-MM-DD` do calendário (sem fuso). */
export function addDays(date: string, days: number): string {
  const [year, month, day] = parseIsoDate(date);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return isoDate(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
}

/** Domingo da semana da data (a semana do calendário começa no domingo). */
export function weekStart(date: string): string {
  const [year, month, day] = parseIsoDate(date);
  return addDays(date, -new Date(Date.UTC(year, month - 1, day)).getUTCDay());
}

/** As 42 datas (6 semanas, de domingo a sábado) da grade do mês. */
export function monthGrid(year: number, month: number): string[] {
  const first = weekStart(isoDate(year, month, 1));
  return Array.from({ length: 42 }, (_, index) => addDays(first, index));
}

export type ShiftUnit = 'DAYS' | 'HOURS' | 'MINUTES';

/**
 * Desloca um instante (CMP-09.1, CMP-10.2). Em dias, soma no calendário local e mantém a hora de
 * parede, mesmo atravessando o horário de verão; em horas e minutos, soma tempo absoluto.
 */
export function shiftInstant(
  instant: Date | number,
  amount: number,
  unit: ShiftUnit,
  timeZone: string,
): Date {
  const ms = typeof instant === 'number' ? instant : instant.getTime();
  if (unit === 'HOURS') return new Date(ms + amount * 60 * MINUTE_MS);
  if (unit === 'MINUTES') return new Date(ms + amount * MINUTE_MS);
  const parts = zonedParts(ms, timeZone);
  const [year, month, day] = parseIsoDate(addDays(isoDate(parts.year, parts.month, parts.day), amount));
  return fromZonedParts({ year, month, day, hour: parts.hour, minute: parts.minute }, timeZone);
}
