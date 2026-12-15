import { describe, expect, it } from 'vitest';
import { addMonths, dueAutoMonth, isReportableMonth, lastDayOf, monthRange } from './report-month';

const SP = 'America/Sao_Paulo';

describe('report-month', () => {
  it('[REL-03.1] mês corrente e os 12 anteriores, no fuso da sub-conta', () => {
    // 01/01/2027 01:00 UTC ainda é 31/12/2026 em São Paulo.
    const now = new Date('2027-01-01T01:00:00.000Z');
    expect(isReportableMonth('2026-12', now, SP)).toBe(true);
    expect(isReportableMonth('2027-01', now, SP)).toBe(false);
    expect(isReportableMonth('2025-12', now, SP)).toBe(true);
    expect(isReportableMonth('2025-11', now, SP)).toBe(false);
  });

  it('[REL-03.2] período do dia 1 ao último dia, ou até hoje no mês corrente', () => {
    const now = new Date('2027-03-15T12:00:00.000Z');
    expect(monthRange('2027-02', now, SP)).toEqual({ from: '2027-02-01', to: '2027-02-28' });
    expect(monthRange('2027-03', now, SP)).toEqual({ from: '2027-03-01', to: '2027-03-15' });
    expect(lastDayOf('2028-02')).toBe('2028-02-29');
    expect(addMonths('2027-01', -1)).toBe('2026-12');
    expect(addMonths('2026-12', 1)).toBe('2027-01');
  });

  it('[REL-04.2] o mês anterior a partir do dia 1º às 08:00 locais', () => {
    // 07:59 em São Paulo (UTC−3) no dia 1º: ainda não.
    expect(dueAutoMonth(new Date('2027-04-01T10:59:00.000Z'), SP)).toBeNull();
    expect(dueAutoMonth(new Date('2027-04-01T11:00:00.000Z'), SP)).toBe('2027-03');
    expect(dueAutoMonth(new Date('2027-01-01T11:00:00.000Z'), SP)).toBe('2026-12');
  });

  it('[REL-04.2] janela até o fim do dia 3 locais: atraso tolerado, envio ligado no meio do mês não manda', () => {
    // Scheduler parado até o dia 3, 23:59 em São Paulo: ainda envia.
    expect(dueAutoMonth(new Date('2027-04-04T02:59:00.000Z'), SP)).toBe('2027-03');
    // Dia 4, 00:00 em São Paulo (ainda dia 3 em UTC): fora da janela.
    expect(dueAutoMonth(new Date('2027-04-04T03:00:00.000Z'), SP)).toBeNull();
    // Envio ligado no meio do mês: nenhum mês a mandar.
    expect(dueAutoMonth(new Date('2027-04-20T03:00:00.000Z'), SP)).toBeNull();
    // Último dia do mês: nada (o mês corrente ainda não fechou).
    expect(dueAutoMonth(new Date('2027-04-30T20:00:00.000Z'), SP)).toBeNull();
  });
});
