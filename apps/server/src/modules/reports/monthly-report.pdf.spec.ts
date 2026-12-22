import { describe, expect, it } from 'vitest';
import { pdfText } from '../../../test/pdf-text';
import {
  CATEGORIES_TITLE,
  formatDelta,
  GOALS_TITLE,
  type MonthlyReportData,
  monthLabel,
  DAILY_TITLE,
  NO_DAILY_TEXT,
  NO_POSTS_TEXT,
  renderMonthlyReport,
  SOURCES_TEXT,
} from './monthly-report.pdf';

const base = (): MonthlyReportData => ({
  agencyName: 'Mais Pacientes',
  logo: null,
  locationName: 'Clínica São José',
  timezone: 'America/Sao_Paulo',
  month: '2027-03',
  generatedAt: new Date('2027-04-01T11:05:00.000Z'),
  kpis: {
    posts: { value: 12, deltaPct: 20 },
    reach: { value: 15_430, deltaPct: -12.34 },
    views: { value: 30_001, deltaPct: null },
    engagement: { value: 1_234, deltaPct: 0 },
    engagementRate: { value: 0.0423, deltaPct: 5 },
    followers: { value: 5_678, deltaPct: 1.5 },
  },
  dailyReach: Array.from({ length: 31 }, (_, i) => ({
    date: `2027-03-${String(i + 1).padStart(2, '0')}`,
    reach: i % 3 === 0 ? null : 100 * (i + 1),
  })),
  dailyViews: Array.from({ length: 31 }, (_, i) => ({
    date: `2027-03-${String(i + 1).padStart(2, '0')}`,
    views: i % 4 === 0 ? null : 50 * (i + 1),
  })),
  topPosts: [
    {
      publishedAt: '2027-03-10T13:00:00.000Z',
      platform: 'INSTAGRAM',
      captionExcerpt: 'Cuidados com a pele no verão',
      origin: 'COMPOSER',
      reach: 4_000,
      engagement: 321,
    },
    {
      publishedAt: '2027-03-02T02:00:00.000Z',
      platform: 'FACEBOOK',
      captionExcerpt: 'Legenda\ncom quebra',
      origin: 'NATIVE',
      reach: null,
      engagement: 12,
    },
  ],
  categories: [],
  goals: [],
});

describe('monthly-report.pdf', () => {
  it('[REL-03.1] cabeçalho, KPIs com variação, top 5 e rodapé com a geração e as fontes', async () => {
    const pdf = await renderMonthlyReport(base());
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const text = pdfText(pdf);
    for (const expected of [
      'Mais Pacientes',
      'Clínica São José',
      'Relatório de março de 2027',
      'Publicações',
      '12',
      '+20,0% vs. mês anterior',
      '15.430',
      '-12,3% vs. mês anterior',
      '30.001',
      '— vs. mês anterior',
      '1.234',
      '4,2%',
      'Seguidores (fim do mês)',
      '5.678',
      DAILY_TITLE,
      'Alcance',
      'Visualizações',
      'Top 5 posts por engajamento',
      '10/03/2027',
      'Instagram',
      'Cuidados com a pele no verão',
      '4.000',
      '321',
      // 02:00 UTC do dia 2 ainda é dia 1 em São Paulo.
      '01/03/2027',
      'Legenda com quebra',
      `Gerado em 01/04/2027 às 08:05 (America/Sao_Paulo) · ${SOURCES_TEXT}`,
    ]) {
      expect(text, expected).toContain(expected);
    }
    expect(text).not.toContain(NO_POSTS_TEXT);
  });

  it('[REL-03.3] mês vazio: KPIs zerados ou "—" e "Nenhum post publicado neste mês"', async () => {
    const data = base();
    data.kpis = {
      posts: { value: 0, deltaPct: null },
      reach: { value: null, deltaPct: null },
      views: { value: null, deltaPct: null },
      engagement: { value: null, deltaPct: null },
      engagementRate: { value: null, deltaPct: null },
      followers: { value: null, deltaPct: null },
    };
    data.dailyReach = data.dailyReach.map((d) => ({ ...d, reach: null }));
    data.dailyViews = data.dailyViews.map((d) => ({ ...d, views: null }));
    data.topPosts = [];
    const text = pdfText(await renderMonthlyReport(data));
    expect(text).toContain(NO_POSTS_TEXT);
    expect(text).toContain('0');
    expect(text.filter((t) => t === '—').length).toBe(5);
    expect(text).toContain(NO_DAILY_TEXT);
  });

  it('[MTY-02.1] sub-conta só com YouTube: visualizações diárias da conta sem o texto de vazio', async () => {
    const data = base();
    data.dailyReach = data.dailyReach.map((d) => ({ ...d, reach: null }));
    const pdf = await renderMonthlyReport(data);
    const text = pdfText(pdf);
    expect(text).toContain(DAILY_TITLE);
    expect(text).not.toContain(NO_DAILY_TEXT);
    // Maior valor diário das visualizações (dia 31: 50 × 31) no topo do eixo.
    expect(text).toContain('1.550');
    expect(NO_DAILY_TEXT).toBe('Sem dados diários da conta neste mês');
  });

  it('[MTY-02.1] o texto de vazio só aparece quando faltam alcance e visualizações', async () => {
    const data = base();
    data.dailyViews = data.dailyViews.map((d) => ({ ...d, views: null }));
    const text = pdfText(await renderMonthlyReport(data));
    expect(text).not.toContain(NO_DAILY_TEXT);
  });

  it('[REL-03.1] logo inválido cai no nome da agência; legenda longa fica numa linha só', async () => {
    const data = base();
    data.logo = Buffer.from('não é imagem');
    data.topPosts = [{ ...data.topPosts[0]!, captionExcerpt: 'x'.repeat(120) }];
    const pdf = await renderMonthlyReport(data);
    const text = pdfText(pdf);
    expect(text).toContain('Mais Pacientes');
    const caption = text.find((t) => t.startsWith('xxx'))!;
    expect(caption.length).toBeLessThan(120);
    expect(caption.endsWith('…')).toBe(true);
    // Uma página só.
    expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)?.length).toBe(1);
  });

  it('[MTY-03.1] top posts com TikTok e YouTube trazem o nome da rede em pt-BR; rodapé cita as quatro', async () => {
    const data = base();
    data.topPosts = [
      { ...data.topPosts[0]!, platform: 'TIKTOK', captionExcerpt: 'Vídeo do TikTok', reach: null },
      { ...data.topPosts[1]!, platform: 'YOUTUBE', captionExcerpt: 'Vídeo do YouTube', reach: null },
    ];
    const text = pdfText(await renderMonthlyReport(data));
    expect(text).toContain('TikTok');
    expect(text).toContain('YouTube');
    expect(text).not.toContain('TIKTOK');
    expect(text).not.toContain('YOUTUBE');
    expect(SOURCES_TEXT).toBe('dados de Instagram, Facebook, TikTok e YouTube');
  });

  it('[HIS-03.7] top posts com a coluna Origem, "Publicado na rede" no importado', async () => {
    const text = pdfText(await renderMonthlyReport(base()));
    expect(text).toContain('Origem');
    expect(text).toContain('Composer');
    expect(text).toContain('Publicado na rede');
  });

  it('[REL-03.1] formatos pt-BR', () => {
    expect(monthLabel('2027-01')).toBe('janeiro de 2027');
    expect(formatDelta(-4)).toBe('-4,0%');
    expect(formatDelta(null)).toBe('—');
  });

  it('[CAT-05.5] sem categoria no mês, sem a tabela "Desempenho por categoria"', async () => {
    const text = pdfText(await renderMonthlyReport(base()));
    expect(text).not.toContain(CATEGORIES_TITLE);
  });

  it('[CAT-05.5] tabela "Desempenho por categoria" com posts, engajamento, taxa e "Sem categoria" por último', async () => {
    const data = base();
    data.categories = [
      { label: 'Dica de saúde', color: '#2563eb', posts: 7, engagement: 1_200, engagementRate: 0.0512 },
      { label: 'Institucional', color: '#dc2626', posts: 3, engagement: 34, engagementRate: null },
      { label: 'Sem categoria', color: null, posts: 2, engagement: null, engagementRate: null },
    ];
    const pdf = await renderMonthlyReport(data);
    const text = pdfText(pdf);
    for (const expected of [
      CATEGORIES_TITLE,
      'Categoria',
      'Taxa de engajamento',
      'Dica de saúde',
      '1.200',
      '5,1%',
    ]) {
      expect(text, expected).toContain(expected);
    }
    expect(text.indexOf('Sem categoria')).toBeGreaterThan(text.indexOf('Institucional'));
    // Três linhas cabem no fim da primeira página.
    expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)?.length).toBe(1);
  });

  it('[CAT-05.5] 10 categorias e "Sem categoria" passam para a segunda página, com o rodapé no fim', async () => {
    const data = base();
    data.categories = Array.from({ length: 11 }, (_, i) => ({
      label: i === 10 ? 'Sem categoria' : `Categoria ${i + 1}`,
      color: i === 10 ? null : '#16a34a',
      posts: 11 - i,
      engagement: 100 - i,
      engagementRate: 0.1 - i / 100,
    }));
    const pdf = await renderMonthlyReport(data);
    const text = pdfText(pdf);
    expect(text).toContain('Categoria 10');
    expect(text).toContain(`Gerado em 01/04/2027 às 08:05 (America/Sao_Paulo) · ${SOURCES_TEXT}`);
    expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)?.length).toBe(2);
  });
  it('[MTA-02.3] sem metas, sem a seção "Metas do mês"', async () => {
    const text = pdfText(await renderMonthlyReport(base()));
    expect(text).not.toContain(GOALS_TITLE);
  });

  it('[MTA-02.3] "Metas do mês" depois do top 5 e antes das categorias, com resultado, meta e situação', async () => {
    const data = base();
    data.goals = [
      { metric: 'POSTS', target: 8, current: 9, achieved: true },
      { metric: 'REACH', target: 50_000, current: 12_345, achieved: false },
      { metric: 'ENGAGEMENT_RATE', target: 3, current: 2.5, achieved: false },
      { metric: 'FOLLOWER_GROWTH', target: 100, current: null, achieved: false },
    ];
    data.categories = [
      { label: 'Dica de saúde', color: '#2563eb', posts: 7, engagement: 1_200, engagementRate: 0.0512 },
    ];
    const pdf = await renderMonthlyReport(data);
    const text = pdfText(pdf);
    for (const expected of [
      GOALS_TITLE,
      'Posts publicados',
      'Alcance',
      'Novos seguidores',
      '12.345',
      '50.000',
      '2,5%',
      '3%',
      'Atingida',
      'Não atingida',
    ]) {
      expect(text, expected).toContain(expected);
    }
    expect(text.filter((t) => t === 'Não atingida')).toHaveLength(3);
    expect(text.indexOf(GOALS_TITLE)).toBeGreaterThan(text.indexOf('Top 5 posts por engajamento'));
    expect(text.indexOf(GOALS_TITLE)).toBeLessThan(text.indexOf(CATEGORIES_TITLE));
  });

  it('[MTA-02.3] metas e 11 categorias: o que não cabe vai para a segunda página, com o rodapé no fim', async () => {
    const data = base();
    data.goals = [
      { metric: 'POSTS', target: 8, current: 9, achieved: true },
      { metric: 'REACH', target: 50_000, current: 12_345, achieved: false },
      { metric: 'ENGAGEMENT_RATE', target: 3, current: 2.5, achieved: false },
      { metric: 'FOLLOWER_GROWTH', target: 100, current: 40, achieved: false },
    ];
    data.categories = Array.from({ length: 11 }, (_, i) => ({
      label: i === 10 ? 'Sem categoria' : `Categoria ${i + 1}`,
      color: i === 10 ? null : '#16a34a',
      posts: 11 - i,
      engagement: 100 - i,
      engagementRate: 0.1 - i / 100,
    }));
    const pdf = await renderMonthlyReport(data);
    const text = pdfText(pdf);
    expect(text).toContain(GOALS_TITLE);
    expect(text).toContain('Sem categoria');
    expect(text[text.length - 1]).toContain('Gerado em');
    expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)?.length).toBe(2);
  });
});
