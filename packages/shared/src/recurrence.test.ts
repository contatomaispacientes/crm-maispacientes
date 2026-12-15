import { describe, expect, it } from 'vitest';
import {
  describeRepeat,
  isoWeekdayOfDate,
  minuteOfDayOf,
  occurrences,
  repeatRuleProblem,
} from './recurrence.js';

const iso = (dates: Date[]) => dates.map((date) => date.toISOString());

describe('[LOP-02.2] ocorrências da série', () => {
  it('[LOP-02.2] só os dias da semana escolhidos, a partir do início', () => {
    // 04/01/2027 é segunda.
    expect(isoWeekdayOfDate('2027-01-04')).toBe(1);
    expect(isoWeekdayOfDate('2027-01-10')).toBe(7);
    const result = occurrences(
      { weekdays: [2, 4], until: null },
      '2027-01-05',
      9 * 60,
      '2027-01-01',
      '2027-01-14',
      'America/Sao_Paulo',
    );
    expect(iso(result)).toEqual([
      '2027-01-05T12:00:00.000Z',
      '2027-01-07T12:00:00.000Z',
      '2027-01-12T12:00:00.000Z',
      '2027-01-14T12:00:00.000Z',
    ]);
  });

  it('[LOP-02.2] não passa da data final (inclusiva)', () => {
    const result = occurrences(
      { weekdays: [1, 2, 3, 4, 5, 6, 7], until: '2027-01-06' },
      '2027-01-04',
      18 * 60 + 30,
      '2027-01-05',
      '2027-02-01',
      'America/Sao_Paulo',
    );
    expect(iso(result)).toEqual(['2027-01-05T21:30:00.000Z', '2027-01-06T21:30:00.000Z']);
  });
});

describe('[LOP-02.3] fuso da sub-conta e horário de verão', () => {
  const NY = 'America/New_York';

  it('[LOP-02.3] 09:00 continua 09:00 local quando o deslocamento UTC muda (America/New_York)', () => {
    // O horário de verão começa em 14/03/2027: de UTC−5 para UTC−4.
    const result = occurrences(
      { weekdays: [1], until: null },
      '2027-03-01',
      9 * 60,
      '2027-03-01',
      '2027-03-22',
      NY,
    );
    expect(iso(result)).toEqual([
      '2027-03-01T14:00:00.000Z',
      '2027-03-08T14:00:00.000Z',
      '2027-03-15T13:00:00.000Z',
      '2027-03-22T13:00:00.000Z',
    ]);
    expect(result.every((date) => minuteOfDayOf(date, NY) === 9 * 60)).toBe(true);
  });

  it('[LOP-02.3] na volta do horário de verão (07/11/2027) o horário local se mantém', () => {
    const result = occurrences(
      { weekdays: [7], until: null },
      '2027-10-31',
      9 * 60,
      '2027-10-31',
      '2027-11-07',
      NY,
    );
    expect(iso(result)).toEqual(['2027-10-31T13:00:00.000Z', '2027-11-07T14:00:00.000Z']);
  });

  it('[LOP-02.3] hora local que não existe (02:30 de 14/03/2027) avança para 03:00', () => {
    const result = occurrences(
      { weekdays: [7], until: null },
      '2027-03-14',
      2 * 60 + 30,
      '2027-03-14',
      '2027-03-14',
      NY,
    );
    expect(iso(result)).toEqual(['2027-03-14T07:00:00.000Z']);
  });
});

describe('[LOP-02.5] regra contra o primeiro horário', () => {
  const TZ = 'America/Sao_Paulo';
  // Terça, 05/01/2027, 09:00 em São Paulo.
  const AT = new Date('2027-01-05T12:00:00Z');

  it('[LOP-02.5] o dia do primeiro horário precisa estar entre os dias', () => {
    expect(repeatRuleProblem({ weekdays: [1, 3], until: null }, AT, TZ)).toBe('WEEKDAY_NOT_INCLUDED');
    expect(repeatRuleProblem({ weekdays: [2], until: null }, AT, TZ)).toBeNull();
  });

  it('[LOP-02.5] data final antes do primeiro horário ou a mais de 365 dias', () => {
    expect(repeatRuleProblem({ weekdays: [2], until: '2027-01-04' }, AT, TZ)).toBe('UNTIL_BEFORE_START');
    expect(repeatRuleProblem({ weekdays: [2], until: '2027-01-05' }, AT, TZ)).toBeNull();
    expect(repeatRuleProblem({ weekdays: [2], until: '2028-01-05' }, AT, TZ)).toBeNull();
    expect(repeatRuleProblem({ weekdays: [2], until: '2028-01-06' }, AT, TZ)).toBe('UNTIL_TOO_FAR');
  });
});

describe('[LOP-02.1] resumo da repetição', () => {
  it('[LOP-02.1] descreve dias, horário e data final em pt-BR', () => {
    expect(describeRepeat({ weekdays: [4, 2], until: '2027-03-31' }, 9 * 60)).toBe(
      'Toda terça e quinta às 09:00, até 31/03/2027',
    );
    expect(describeRepeat({ weekdays: [6], until: null }, 10 * 60 + 30)).toBe('Todo sábado às 10:30');
    expect(describeRepeat({ weekdays: [1, 2, 3, 4, 5, 6, 7], until: null }, 18 * 60)).toBe(
      'Todos os dias às 18:00',
    );
  });
});
