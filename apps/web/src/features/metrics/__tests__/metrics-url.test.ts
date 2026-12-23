import { describe, expect, it } from 'vitest';
import { formatDelta, formatRate, updatedAgo } from '../metrics-format';
import { activePreset, metricsSearch, readMetricsUrl } from '../metrics-url';

const TODAY = '2026-12-14';
const ACCOUNT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('estatísticas: URL ⇄ estado', () => {
  it('[MET-04.1] sem período na URL, abre nos últimos 30 dias até hoje', () => {
    const state = readMetricsUrl(new URLSearchParams(), TODAY);
    expect(state).toMatchObject({
      from: '2026-11-15',
      to: TODAY,
      sort: 'publishedAt',
      order: 'desc',
      page: 1,
    });
    expect(activePreset(state, TODAY, [7, 14, 30, 90])).toBe(30);
  });

  it('[MET-04.1] lê período, contas, redes, ordem e página; escreve de volta igual', () => {
    const params = new URLSearchParams(
      `de=2026-10-01&ate=2026-10-31&contas=${ACCOUNT}&redes=INSTAGRAM&ordem=engagement&dir=asc&pagina=2`,
    );
    const state = readMetricsUrl(params, TODAY);
    expect(state).toEqual({
      from: '2026-10-01',
      to: '2026-10-31',
      accountIds: [ACCOUNT],
      platforms: ['INSTAGRAM'],
      categoryIds: [],
      tagIds: [],
      origins: [],
      collab: null,
      sort: 'engagement',
      order: 'asc',
      page: 2,
    });
    expect(metricsSearch(state).toString()).toBe(params.toString());
    expect(activePreset(state, TODAY, [7, 14, 30, 90])).toBeNull();
  });

  it('[COL-04.2] o filtro "Em colaboração" vai e volta pela URL; valor inválido vira "todos"', () => {
    const params = new URLSearchParams('de=2026-10-01&ate=2026-10-31&colab=nao');
    const state = readMetricsUrl(params, TODAY);
    expect(state.collab).toBe('no');
    expect(metricsSearch(state).toString()).toBe(params.toString());
    expect(readMetricsUrl(new URLSearchParams('colab=talvez'), TODAY).collab).toBeNull();
  });

  it('[MET-04.1] período invertido ou com mais de 93 dias cai no padrão; valores inválidos são ignorados', () => {
    expect(readMetricsUrl(new URLSearchParams('de=2026-12-10&ate=2026-12-01'), TODAY).from).toBe(
      '2026-11-15',
    );
    // 94 dias inclusivos.
    expect(readMetricsUrl(new URLSearchParams('de=2026-09-01&ate=2026-12-03'), TODAY).from).toBe(
      '2026-11-15',
    );
    // 93 dias inclusivos passam.
    expect(readMetricsUrl(new URLSearchParams('de=2026-09-02&ate=2026-12-03'), TODAY).from).toBe(
      '2026-09-02',
    );
    const state = readMetricsUrl(new URLSearchParams('contas=x&redes=LINKEDIN&ordem=hack&pagina=-1'), TODAY);
    expect(state).toMatchObject({ accountIds: [], platforms: [], sort: 'publishedAt', page: 1 });
  });

  it('[CAT-05.1] lê e escreve categorias (com "Sem categoria"), tags e origens; ignora inválidos', () => {
    const CATEGORY = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const TAG = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const params = new URLSearchParams(
      `de=2026-10-01&ate=2026-10-31&categorias=${CATEGORY},NONE&tags=${TAG}&origens=QUEUE,CSV`,
    );
    const state = readMetricsUrl(params, TODAY);
    expect(state).toMatchObject({
      categoryIds: [CATEGORY, 'NONE'],
      tagIds: [TAG],
      origins: ['QUEUE', 'CSV'],
    });
    expect(metricsSearch(state).toString()).toBe(params.toString());
    expect(readMetricsUrl(new URLSearchParams('categorias=x&tags=NONE&origens=OUTRA'), TODAY)).toMatchObject({
      categoryIds: [],
      tagIds: [],
      origins: [],
    });
  });
});

describe('estatísticas: formatos', () => {
  it('[MET-04.3] variação com sinal e "—" sem base', () => {
    expect(formatDelta(25)).toBe('+25,0%');
    expect(formatDelta(-4)).toBe('−4,0%');
    expect(formatDelta(null)).toBe('—');
    expect(formatRate(0.0425)).toBe('4,3%');
    expect(formatRate(null)).toBe('—');
  });

  it('[MET-03.1] "Atualizado há X min"', () => {
    const now = Date.parse('2026-12-14T15:00:00.000Z');
    expect(updatedAgo('2026-12-14T14:45:00.000Z', now)).toBe('Atualizado há 15 min');
    expect(updatedAgo('2026-12-14T12:00:00.000Z', now)).toBe('Atualizado há 3 h');
    expect(updatedAgo('2026-12-12T12:00:00.000Z', now)).toBe('Atualizado há 2 dias');
    expect(updatedAgo(null, now)).toBe('Ainda sem sincronização');
  });
});
