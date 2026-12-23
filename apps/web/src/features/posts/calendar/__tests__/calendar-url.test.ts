import { describe, expect, it } from 'vitest';
import {
  calendarPeriod,
  calendarSearch,
  clearFilters,
  readCalendarUrl,
  readLastView,
  saveLastView,
  shiftPeriod,
  type CalendarState,
} from '../calendar-url';
import { formatCalendarDate, formatDateTimeIn, periodTitle, timezoneLabel } from '../calendar-format';

const TODAY = '2026-12-14';
const ACCOUNT_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACCOUNT_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CATEGORY_1 = 'c0000000-0000-4000-8000-000000000001';
const TAG_1 = 'd0000000-0000-4000-8000-000000000001';

const read = (search: string, fallbackView?: CalendarState['view']) =>
  readCalendarUrl(new URLSearchParams(search), { today: TODAY, fallbackView });

const full: CalendarState = {
  view: 'semana',
  date: '2026-12-09',
  status: ['SCHEDULED', 'FAILED'],
  accountIds: [ACCOUNT_1, ACCOUNT_2],
  platform: 'INSTAGRAM',
  approval: 'PENDING',
  collab: 'yes',
  q: 'dica de saúde',
  categoryIds: [CATEGORY_1, 'NONE'],
  tagIds: [TAG_1],
  origins: ['QUEUE', 'CSV'],
  page: 2,
};

describe('calendar-url', () => {
  it('[CMP-03.3][CAT-04.2][COL-04.2] estado → URL → estado devolve o mesmo estado', () => {
    const search = calendarSearch(full);
    expect(Object.fromEntries(search)).toEqual({
      visao: 'semana',
      data: '2026-12-09',
      status: 'SCHEDULED,FAILED',
      contas: `${ACCOUNT_1},${ACCOUNT_2}`,
      rede: 'INSTAGRAM',
      aprovacao: 'PENDING',
      colab: 'sim',
      q: 'dica de saúde',
      categorias: `${CATEGORY_1},NONE`,
      tags: TAG_1,
      origens: 'QUEUE,CSV',
      pagina: '2',
    });
    expect(read(search.toString())).toEqual(full);
  });

  it('[CMP-03.3] sem filtros, a URL leva só visão e data', () => {
    expect(calendarSearch(read('')).toString()).toBe(`visao=mes&data=${TODAY}`);
  });

  it('[CMP-03.4] filtro inválido e visão desconhecida caem no padrão do campo, sem erro', () => {
    const state = read(
      'visao=ano&data=2026-13-45&status=SCHEDULED,QUALQUER&contas=nao-e-uuid&rede=ORKUT&aprovacao=TALVEZ&colab=talvez&q=ab&pagina=-3&extra=1',
    );
    expect(state).toEqual({
      view: 'mes',
      date: TODAY,
      status: [],
      accountIds: [],
      platform: null,
      approval: null,
      collab: null,
      q: null,
      categoryIds: [],
      tagIds: [],
      origins: [],
      page: 1,
    });
  });

  it('[CAT-04.2] categoria, tag ou origem inválida na URL cai no padrão do campo', () => {
    const state = read(`categorias=nao-e-uuid&tags=${TAG_1}&origens=NATIVA`);
    expect(state).toMatchObject({ categoryIds: [], tagIds: [TAG_1], origins: [] });
    expect(read('categorias=NONE').categoryIds).toEqual(['NONE']);
  });

  it('[APR-02.5] filtro de aprovação vai e volta pela URL', () => {
    expect(read('aprovacao=CHANGES_REQUESTED').approval).toBe('CHANGES_REQUESTED');
    expect(calendarSearch(read('aprovacao=PENDING')).get('aprovacao')).toBe('PENDING');
    expect(read('').approval).toBeNull();
  });

  it('[CMP-03.4] um campo inválido não derruba os válidos', () => {
    const state = read('visao=dia&data=2026-12-01&rede=TIKTOK&status=NADA');
    expect(state).toMatchObject({ view: 'dia', date: '2026-12-01', platform: 'TIKTOK', status: [] });
  });

  it('[CMP-03.4] mais de 25 contas na URL é ignorado', () => {
    const ids = Array.from(
      { length: 26 },
      (_, i) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`,
    );
    expect(read(`contas=${ids.join(',')}`).accountIds).toEqual([]);
  });

  it('[CMP-01.4] sem visão na URL vale a última usada; com visão na URL, a da URL', () => {
    expect(read('', 'lista').view).toBe('lista');
    expect(read('visao=dia', 'lista').view).toBe('dia');
  });

  it('[CMP-01.4] a última visão é guardada por usuário', () => {
    saveLastView('user-1', 'semana');
    saveLastView('user-2', 'lista');
    expect(readLastView('user-1')).toBe('semana');
    expect(readLastView('user-2')).toBe('lista');
    expect(readLastView('user-3')).toBeNull();
    expect(readLastView(undefined)).toBeNull();
    localStorage.setItem('crm:calendar-view:user-4', 'ano');
    expect(readLastView('user-4')).toBeNull();
  });

  it('[CMP-03.5] limpar filtros mantém visão e data', () => {
    expect(clearFilters(full)).toEqual({
      view: 'semana',
      date: '2026-12-09',
      status: [],
      accountIds: [],
      platform: null,
      approval: null,
      collab: null,
      q: null,
      categoryIds: [],
      tagIds: [],
      origins: [],
      page: 1,
    });
  });

  it('[CMP-01.1] período e navegação de cada visão', () => {
    expect(calendarPeriod('mes', '2026-12-14')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(calendarPeriod('lista', '2027-02-10')).toEqual({ from: '2027-02-01', to: '2027-02-28' });
    // A semana começa no domingo.
    expect(calendarPeriod('semana', '2026-12-14')).toEqual({ from: '2026-12-13', to: '2026-12-19' });
    expect(calendarPeriod('dia', '2026-12-14')).toEqual({ from: '2026-12-14', to: '2026-12-14' });

    expect(shiftPeriod('mes', '2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftPeriod('mes', '2026-01-31', -1)).toBe('2025-12-01');
    expect(shiftPeriod('semana', '2026-12-30', 1)).toBe('2027-01-06');
    expect(shiftPeriod('dia', '2027-01-01', -1)).toBe('2026-12-31');
  });
});

describe('calendar-format', () => {
  it('[CMP-01.6] datas em dd/mm/aaaa e horas em 24 h, sem AM/PM', () => {
    expect(formatCalendarDate('2026-12-09')).toBe('09/12/2026');
    expect(formatDateTimeIn('2026-12-14T21:05:00.000Z', 'America/Sao_Paulo')).toBe('14/12/2026 18:05');
    expect(formatDateTimeIn('2026-12-15T02:30:00.000Z', 'America/Sao_Paulo')).toBe('14/12/2026 23:30');
    expect(periodTitle('mes', '2026-12-01', '2026-12-31')).toBe('Dezembro de 2026');
    expect(periodTitle('semana', '2026-12-13', '2026-12-19')).toBe('13/12/2026 a 19/12/2026');
    expect(periodTitle('dia', '2026-12-14', '2026-12-14')).toBe('Segunda-feira, 14/12/2026');
  });

  it('[CMP-01.3] horário e fuso da sub-conta, não do navegador', () => {
    expect(formatDateTimeIn('2026-12-14T21:05:00.000Z', 'America/New_York')).toBe('14/12/2026 16:05');
    const december = new Date('2026-12-14T12:00:00.000Z');
    expect(timezoneLabel('America/Sao_Paulo', december)).toBe('Horários em America/Sao_Paulo (GMT-03:00)');
    expect(timezoneLabel('America/New_York', december)).toBe('Horários em America/New_York (GMT-05:00)');
    expect(timezoneLabel('UTC', december)).toBe('Horários em UTC (GMT+00:00)');
  });
});
