/** Recorrência semanal (spec 06, LOP-02): regra, ocorrências no fuso e o resumo em pt-BR. */
import { addDays, fromZonedParts, localDate, zonedParts } from './date.js';
import { isoWeekdayFromJs } from './best-time.js';

/** Ocorrências materializadas até este tanto de dias à frente (8 semanas, LOP-02.2). */
export const SERIES_HORIZON_DAYS = 56;
/** A data final pode ficar no máximo este tanto de dias depois do primeiro horário (LOP-02.5). */
export const REPEAT_MAX_DAYS = 365;

/** Regra de repetição: dias ISO (1 = segunda … 7 = domingo) e o último dia local (ou sem fim). */
export interface RepeatRuleData {
  weekdays: number[];
  /** `YYYY-MM-DD` no fuso da sub-conta; `null` = sem fim. */
  until: string | null;
}

/** Dia da semana ISO (1 = segunda … 7 = domingo) de uma data `YYYY-MM-DD` do calendário. */
export function isoWeekdayOfDate(date: string): number {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return isoWeekdayFromJs(new Date(Date.UTC(year, month - 1, day)).getUTCDay());
}

/** Dia da semana ISO do instante no fuso. */
export function isoWeekdayOf(instant: Date | number, timeZone: string): number {
  return isoWeekdayFromJs(zonedParts(instant, timeZone).weekday);
}

/** Minuto do dia (0 a 1439) do instante no fuso: o horário local da série. */
export function minuteOfDayOf(instant: Date | number, timeZone: string): number {
  const parts = zonedParts(instant, timeZone);
  return parts.hour * 60 + parts.minute;
}

/**
 * Instantes UTC das ocorrências nos dias locais de `[fromDate, toDate]` (inclusivos) que caem em
 * `rule.weekdays`, não antes de `startsOn` e não depois de `rule.until` (LOP-02.2, LOP-02.3).
 * O horário de parede é sempre `minuteOfDay` no fuso; uma hora que não existe (início do horário
 * de verão) avança para o primeiro minuto válido, como em `fromZonedParts`.
 */
export function occurrences(
  rule: RepeatRuleData,
  startsOn: string,
  minuteOfDay: number,
  fromDate: string,
  toDate: string,
  timeZone: string,
): Date[] {
  const first = fromDate > startsOn ? fromDate : startsOn;
  const last = rule.until !== null && rule.until < toDate ? rule.until : toDate;
  const weekdays = new Set(rule.weekdays);
  const hour = Math.floor(minuteOfDay / 60);
  const minute = minuteOfDay % 60;
  const result: Date[] = [];
  for (let date = first; date <= last; date = addDays(date, 1)) {
    if (!weekdays.has(isoWeekdayOfDate(date))) continue;
    const [year, month, day] = date.split('-').map(Number) as [number, number, number];
    result.push(fromZonedParts({ year, month, day, hour, minute }, timeZone));
  }
  return result;
}

/** Motivo de recusa da regra em relação ao primeiro horário (LOP-02.5); `null` quando vale. */
export type RepeatRuleProblem = 'WEEKDAY_NOT_INCLUDED' | 'UNTIL_BEFORE_START' | 'UNTIL_TOO_FAR';

export const REPEAT_RULE_MESSAGES: Readonly<Record<RepeatRuleProblem, string>> = Object.freeze({
  WEEKDAY_NOT_INCLUDED: 'Marque o dia da semana do primeiro horário',
  UNTIL_BEFORE_START: 'A data final precisa ser no dia do primeiro horário ou depois',
  UNTIL_TOO_FAR: `A data final pode ser no máximo ${REPEAT_MAX_DAYS} dias depois do primeiro horário`,
});

/**
 * Confere a regra contra o primeiro horário no fuso (LOP-02.1, LOP-02.5): o dia de `at` precisa
 * estar nos dias escolhidos, e `until` entre o dia de `at` e `REPEAT_MAX_DAYS` dias depois.
 */
export function repeatRuleProblem(
  rule: RepeatRuleData,
  at: Date | number,
  timeZone: string,
): RepeatRuleProblem | null {
  if (!rule.weekdays.includes(isoWeekdayOf(at, timeZone))) return 'WEEKDAY_NOT_INCLUDED';
  if (rule.until === null) return null;
  const startsOn = localDate(at, timeZone);
  if (rule.until < startsOn) return 'UNTIL_BEFORE_START';
  if (rule.until > addDays(startsOn, REPEAT_MAX_DAYS)) return 'UNTIL_TOO_FAR';
  return null;
}

const WEEKDAY_NAMES = ['segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo'] as const;
/** Rótulos curtos dos botões, de segunda (1) a domingo (7). */
export const WEEKDAY_SHORT_LABELS = ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'] as const;

const joinPt = (items: readonly string[]) =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`;

/**
 * Resumo da regra em pt-BR (seção 3.4): "Toda terça e quinta às 09:00, até 31/03/2027",
 * "Todo sábado às 10:30", "Todos os dias às 18:00".
 */
export function describeRepeat(rule: RepeatRuleData, minuteOfDay: number): string {
  const time = `${String(Math.floor(minuteOfDay / 60)).padStart(2, '0')}:${String(minuteOfDay % 60).padStart(2, '0')}`;
  const days = [...new Set(rule.weekdays)].sort((a, b) => a - b);
  const prefix =
    days.length === 7
      ? 'Todos os dias'
      : `${days[0]! >= 6 ? 'Todo' : 'Toda'} ${joinPt(days.map((day) => WEEKDAY_NAMES[day - 1]!))}`;
  const until = rule.until ? `, até ${rule.until.split('-').reverse().join('/')}` : '';
  return `${prefix} às ${time}${until}`;
}
