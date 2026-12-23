import { describe, expect, it } from 'vitest';
import { metricsCsv, metricsCsvFileName, slugOf } from './metrics-csv';
import type { MetricsExportRow } from './metrics.service';

const row = (overrides: Partial<MetricsExportRow> = {}): MetricsExportRow => ({
  platform: 'INSTAGRAM',
  format: 'CAROUSEL',
  publishedAt: new Date('2027-03-11T02:30:00Z'),
  accountName: 'Dra. Alfa',
  caption: 'Legenda',
  permalink: 'https://rede.example/p/1',
  collectedAt: null,
  views: 1234,
  reach: 0,
  likes: null,
  comments: 2,
  shares: null,
  saves: null,
  engagement: 2,
  engagementRate: null,
  categoryName: null,
  tagNames: [],
  origin: 'COMPOSER',
  collaborators: [],
  ...overrides,
});

describe('metricsCsv', () => {
  it('[REL-02.1][REL-02.2] data no fuso, contagem sem milhar, zero é zero e ausente é vazio', () => {
    const text = metricsCsv({ locationName: 'X', timezone: 'America/Sao_Paulo', rows: [row()] });
    const line = text.split('\r\n')[1];
    expect(line).toBe(
      '10/03/2027 23:30;Instagram;Dra. Alfa;Carrossel;Legenda;https://rede.example/p/1;1234;0;;2;;;2;;;;;Composer;',
    );
  });

  it('[REL-02.2] taxa em porcentagem com vírgula', () => {
    const text = metricsCsv({
      locationName: 'X',
      timezone: 'UTC',
      rows: [row({ engagementRate: 0.04567, collectedAt: new Date('2027-03-12T08:05:00Z') })],
    });
    expect(text.split('\r\n')[1]!.split(';').slice(-6, -4)).toEqual(['4,57', '12/03/2027 08:05']);
  });

  it('[REL-02.1] legenda cortada em 200 caracteres (sem partir emoji)', () => {
    const caption = `${'😀'.repeat(150)}${'b'.repeat(100)}`;
    const text = metricsCsv({ locationName: 'X', timezone: 'UTC', rows: [row({ caption })] });
    const cell = text.split('\r\n')[1]!.split(';')[4]!;
    expect([...cell]).toHaveLength(200);
    expect(cell.startsWith('😀')).toBe(true);
  });
});

describe('categoria, tags e origem', () => {
  it('[CAT-05.4] colunas Categoria, Tags (separadas por " | ") e Origem no fim', () => {
    const text = metricsCsv({
      locationName: 'X',
      timezone: 'UTC',
      rows: [row({ categoryName: 'Dica de saúde', tagNames: ['cardiologia', 'verão'], origin: 'QUEUE' })],
    });
    const [header, line] = text.split('\r\n');
    expect(header!.split(';').slice(-4, -1)).toEqual(['Categoria', 'Tags', 'Origem']);
    expect(line!.split(';').slice(-4, -1)).toEqual(['Dica de saúde', 'cardiologia | verão', 'Fila']);
  });
});

describe('colaboradores', () => {
  it('[COL-04.2] coluna Colaboradores no fim, com os @ separados por espaço; vazia sem collab', () => {
    // A célula começa com `@`: o `toCsv` põe o `'` da proteção contra fórmulas (REL-02.5).
    const text = metricsCsv({
      locationName: 'X',
      timezone: 'UTC',
      rows: [row({ collaborators: ['dra.ana', 'clinica_x'] }), row()],
    });
    const [header, withCollab, without] = text.split('\r\n');
    expect(header!.split(';').at(-1)).toBe('Colaboradores');
    expect(withCollab!.split(';').at(-1)).toBe("'@dra.ana @clinica_x");
    expect(without!.split(';').at(-1)).toBe('');
  });
});

describe('nome do arquivo', () => {
  it('[REL-02.1] slug sem acentos nem símbolos; nome vazio vira "sub-conta"', () => {
    expect(slugOf('Clínica São José — Centro')).toBe('clinica-sao-jose-centro');
    expect(slugOf('"; rm -rf /')).toBe('rm-rf');
    expect(slugOf('***')).toBe('sub-conta');
    expect(metricsCsvFileName('Dra. Ana', '2027-03-01', '2027-03-31')).toBe(
      'estatisticas-dra-ana-2027-03-01-2027-03-31.csv',
    );
  });
});
