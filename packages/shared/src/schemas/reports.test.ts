import { describe, expect, it } from 'vitest';
import {
  AgencyOverviewQuery,
  MetricsExportQuery,
  ReportMonth,
  ReportMonthlyQuery,
  ReportSendBody,
  ReportSettingsBody,
} from './reports.js';

const UUID = '7f9c2ba4-e88f-4e6b-9a4d-2a3a7f0e1b11';

describe('[REL-01.2] AgencyOverviewQuery', () => {
  it('[REL-01.2] presets 7, 30 e 90; padrão 30', () => {
    expect(AgencyOverviewQuery.parse({})).toEqual({ preset: '30' });
    for (const preset of ['7', '30', '90']) expect(AgencyOverviewQuery.parse({ preset })).toEqual({ preset });
  });

  it('[REL-01.2] outro preset ou campo a mais → recusado', () => {
    expect(AgencyOverviewQuery.safeParse({ preset: '14' }).success).toBe(false);
    expect(AgencyOverviewQuery.safeParse({ preset: '30', locationId: UUID }).success).toBe(false);
  });
});

describe('[REL-02.1] MetricsExportQuery', () => {
  it('[REL-02.1] os filtros e a ordenação da tabela de posts, sem paginação', () => {
    expect(
      MetricsExportQuery.parse({ from: '2026-11-01', to: '2026-11-30', platforms: 'INSTAGRAM,FACEBOOK' }),
    ).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
      platforms: ['INSTAGRAM', 'FACEBOOK'],
      sort: 'publishedAt',
      order: 'desc',
    });
  });

  it('[REL-02.1] paginação e campos desconhecidos são recusados', () => {
    const base = { from: '2026-11-01', to: '2026-11-30' };
    expect(MetricsExportQuery.safeParse({ ...base, page: '2' }).success).toBe(false);
    expect(MetricsExportQuery.safeParse({ ...base, pageSize: '50' }).success).toBe(false);
    expect(MetricsExportQuery.safeParse({ ...base, sort: 'caption' }).success).toBe(false);
  });

  it('[REL-02.1] período invertido ou maior que 93 dias é recusado', () => {
    expect(MetricsExportQuery.safeParse({ from: '2026-11-30', to: '2026-11-01' }).success).toBe(false);
    expect(MetricsExportQuery.safeParse({ from: '2026-01-01', to: '2026-06-30' }).success).toBe(false);
  });
});

describe('[REL-03.1] mês do relatório', () => {
  it('[REL-03.1] AAAA-MM com mês de 01 a 12', () => {
    for (const month of ['2026-01', '2026-12']) expect(ReportMonth.safeParse(month).success).toBe(true);
    for (const month of ['2026-00', '2026-13', '2026-1', '26-01', '2026-01-01', '']) {
      expect(ReportMonth.safeParse(month).success, month).toBe(false);
    }
  });

  it('[REL-03.1] query e corpo do envio são estritos', () => {
    expect(ReportMonthlyQuery.parse({ month: '2026-11' })).toEqual({ month: '2026-11' });
    expect(ReportMonthlyQuery.safeParse({ month: '2026-11', x: '1' }).success).toBe(false);
    expect(ReportSendBody.parse({ month: '2026-11' })).toEqual({ month: '2026-11' });
    expect(ReportSendBody.safeParse({}).success).toBe(false);
  });
});

describe('[REL-04.1] configurações do envio mensal', () => {
  it('[REL-04.1] ligado com 1 a 5 e-mails, normalizados', () => {
    expect(ReportSettingsBody.parse({ enabled: true, recipients: [' Dono@Clinica.com '] })).toEqual({
      enabled: true,
      recipients: ['dono@clinica.com'],
    });
    const five = ['a', 'b', 'c', 'd', 'e'].map((x) => `${x}@clinica.com`);
    expect(ReportSettingsBody.safeParse({ enabled: true, recipients: five }).success).toBe(true);
  });

  it('[REL-04.1] desligado aceita nenhum e-mail', () => {
    expect(ReportSettingsBody.safeParse({ enabled: false, recipients: [] }).success).toBe(true);
  });

  it('[REL-04.1] ligado sem e-mail, mais de 5, repetidos (mesmo com maiúsculas) ou inválidos → recusado', () => {
    const bad = [
      { enabled: true, recipients: [] },
      { enabled: true, recipients: ['a', 'b', 'c', 'd', 'e', 'f'].map((x) => `${x}@clinica.com`) },
      { enabled: true, recipients: ['a@clinica.com', 'A@Clinica.com'] },
      { enabled: true, recipients: ['nao-e-email'] },
      { enabled: true, recipients: ['a@clinica.com'], extra: 1 },
      { recipients: ['a@clinica.com'] },
    ];
    for (const body of bad)
      expect(ReportSettingsBody.safeParse(body).success, JSON.stringify(body)).toBe(false);
  });
});
