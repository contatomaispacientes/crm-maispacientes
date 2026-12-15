import { REPORT_MAX_MONTHS_BACK } from '@crmsociais/shared';

const monthName = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });

const toMonth = (year: number, month: number) =>
  `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;

/** `AAAA-MM` → "dezembro de 2026". */
export function monthLabel(month: string): string {
  const [year, monthNumber] = month.split('-').map(Number) as [number, number];
  return monthName.format(new Date(Date.UTC(year, monthNumber - 1, 1)));
}

/** Mês corrente (do dia local `AAAA-MM-DD` da sub-conta) e os 12 anteriores, do mais novo ao mais velho. */
export function reportMonths(today: string): string[] {
  const [year, month] = today.split('-').map(Number) as [number, number];
  return Array.from({ length: REPORT_MAX_MONTHS_BACK + 1 }, (_, back) => {
    const index = year * 12 + (month - 1) - back;
    return toMonth(Math.floor(index / 12), (index % 12) + 1);
  });
}

/** Mês anterior ao do dia local: o que o envio automático manda e o padrão do seletor. */
export const previousMonth = (today: string) => reportMonths(today)[1]!;
