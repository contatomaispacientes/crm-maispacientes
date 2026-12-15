import { localDate, zonedParts } from '@crmsociais/shared';

/** Meses para trás que o relatório aceita além do corrente (REL-03.1). */
export const REPORT_MONTHS_BACK = 12;

const pad = (n: number) => String(n).padStart(2, '0');

/** `AAAA-MM` somando `delta` meses. */
export function addMonths(month: string, delta: number): string {
  const [year, m] = month.split('-').map(Number) as [number, number];
  const index = year * 12 + (m - 1) + delta;
  return `${Math.floor(index / 12)}-${pad((index % 12) + 1)}`;
}

/** Mês corrente (`AAAA-MM`) no fuso. */
export const currentMonth = (now: Date, timezone: string) => localDate(now, timezone).slice(0, 7);

/** Último dia (`AAAA-MM-DD`) do mês. */
export function lastDayOf(month: string): string {
  const [year, m] = month.split('-').map(Number) as [number, number];
  return `${month}-${pad(new Date(Date.UTC(year, m, 0)).getUTCDate())}`;
}

/** O mês corrente ou um dos 12 anteriores, no fuso da sub-conta. */
export function isReportableMonth(month: string, now: Date, timezone: string): boolean {
  const current = currentMonth(now, timezone);
  return month <= current && month >= addMonths(current, -REPORT_MONTHS_BACK);
}

/**
 * Período do relatório (REL-03.2): dia 1 ao último dia do mês, ou até hoje no mês corrente, em
 * datas do fuso da sub-conta.
 */
export function monthRange(month: string, now: Date, timezone: string): { from: string; to: string } {
  const today = localDate(now, timezone);
  const last = lastDayOf(month);
  return { from: `${month}-01`, to: last < today ? last : today };
}

/** `AAAA-MM` → valor de coluna `date` (primeiro dia, meia-noite UTC). */
export const monthValue = (month: string) => new Date(`${month}-01T00:00:00.000Z`);
/** Coluna `date` → `AAAA-MM`. */
export const monthOf = (value: Date) => value.toISOString().slice(0, 7);

/** Último dia local (inclusive) em que a varredura ainda manda o mês anterior (REL-04.2). */
export const AUTO_SEND_LAST_DAY = 3;

/**
 * Mês que o envio automático deve mandar agora (REL-04.2): o anterior, do dia 1º às 08:00 até o fim
 * do dia 3, no fuso da sub-conta. A janela tolera o scheduler parado por um tempo, mas ligar o envio
 * no meio do mês não dispara o relatório do mês anterior: fora dela, nenhum.
 */
export function dueAutoMonth(now: Date, timezone: string): string | null {
  const parts = zonedParts(now, timezone);
  if (parts.day === 1 && parts.hour < 8) return null;
  if (parts.day > AUTO_SEND_LAST_DAY) return null;
  return addMonths(`${parts.year}-${pad(parts.month)}`, -1);
}
