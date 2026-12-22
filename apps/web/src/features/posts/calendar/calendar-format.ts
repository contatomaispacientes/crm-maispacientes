import { zonedParts } from '@crmsociais/shared';
import type { CalendarView } from './calendar-url';

/**
 * Datas e horas do calendário no fuso da sub-conta, não no do navegador (CMP-01.3), no formato
 * brasileiro (dd/mm/aaaa) e em 24 h (CMP-01.6). Montadas à mão a partir das partes do fuso: o
 * `Intl` de cada navegador varia a pontuação entre data e hora.
 */
const pad = (value: number) => String(value).padStart(2, '0');

const MONTHS = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
];
const WEEKDAYS = [
  'Domingo',
  'Segunda-feira',
  'Terça-feira',
  'Quarta-feira',
  'Quinta-feira',
  'Sexta-feira',
  'Sábado',
];

/** `AAAA-MM-DD` → `dd/mm/aaaa`. */
export function formatCalendarDate(date: string): string {
  const [year, month, day] = date.split('-');
  return `${day}/${month}/${year}`;
}

/** Instante → `dd/mm/aaaa HH:mm` no fuso. */
export function formatDateTimeIn(iso: string, timeZone: string): string {
  const p = zonedParts(new Date(iso), timeZone);
  return `${pad(p.day)}/${pad(p.month)}/${p.year} ${pad(p.hour)}:${pad(p.minute)}`;
}

/** Instante → `dd/mm/aaaa` no fuso. */
export function formatDateIn(iso: string, timeZone: string): string {
  const p = zonedParts(new Date(iso), timeZone);
  return `${pad(p.day)}/${pad(p.month)}/${p.year}`;
}

/** Instante → `HH:mm` no fuso. */
export function formatTimeIn(iso: string, timeZone: string): string {
  const p = zonedParts(new Date(iso), timeZone);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** Deslocamento do fuso agora, como `GMT-03:00`. */
export function timezoneOffset(timeZone: string, at: Date = new Date()): string {
  const name =
    new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
      .formatToParts(at)
      .find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
  return name === 'GMT' ? 'GMT+00:00' : name;
}

/** Texto do fuso que fica sempre à vista (CMP-01.3). */
export const timezoneLabel = (timeZone: string, at?: Date) =>
  `Horários em ${timeZone} (${timezoneOffset(timeZone, at)})`;

/** Dia da semana (0 = domingo) de uma data `AAAA-MM-DD`, sem fuso. */
export function weekdayOf(date: string): number {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** Abreviações do cabeçalho da grade, de domingo a sábado. */
export const WEEKDAY_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'] as const;

/** "Segunda-feira, 14/12/2026": rótulo do dia para o leitor de tela e o popover do "+N". */
export const dayLabel = (date: string) => `${WEEKDAYS[weekdayOf(date)]}, ${formatCalendarDate(date)}`;

/** "1 post", "3 posts". */
export const postCount = (count: number) => (count === 1 ? '1 post' : `${count} posts`);

/** `HH:mm` de um minuto do dia (0–1439). */
export const minuteLabel = (minute: number) => `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;

/** Título do período na barra: "Dezembro de 2026", "13/12/2026 a 19/12/2026" ou o dia. */
export function periodTitle(view: CalendarView, from: string, to: string): string {
  if (view === 'semana') return `${formatCalendarDate(from)} a ${formatCalendarDate(to)}`;
  if (view === 'dia') return dayLabel(from);
  const [year, month] = from.split('-').map(Number) as [number, number];
  return `${MONTHS[month - 1]} de ${year}`;
}
