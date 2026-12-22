import {
  GOAL_METRIC_LABELS,
  GOAL_RESULT_LABELS,
  type GoalMetric,
  goalValueLabel,
  type MetricPlatform,
  PLATFORM_LABELS,
  POST_ORIGIN_LABELS,
  type PostOrigin,
  zonedParts,
} from '@crmsociais/shared';
import PDFDocument from 'pdfkit';

/** KPIs do relatório mensal (REL-03.1), na ordem da grade. */
export const REPORT_KPIS = ['posts', 'reach', 'views', 'engagement', 'engagementRate', 'followers'] as const;
export type ReportKpi = (typeof REPORT_KPIS)[number];

const KPI_LABELS: Record<ReportKpi, string> = {
  posts: 'Publicações',
  reach: 'Alcance',
  views: 'Visualizações',
  engagement: 'Engajamento',
  engagementRate: 'Taxa de engajamento',
  followers: 'Seguidores (fim do mês)',
};

export interface ReportKpiValue {
  value: number | null;
  /** Variação % contra o mês anterior; nulo sem base ("—"). */
  deltaPct: number | null;
}

export interface ReportTopPost {
  publishedAt: string;
  platform: MetricPlatform;
  captionExcerpt: string;
  /** HIS-03.7: origem do post (CAT-03.6), "Publicado na rede" no importado. */
  origin: PostOrigin;
  reach: number | null;
  engagement: number | null;
}

/** Linha da tabela "Desempenho por categoria" (CAT-05.5). */
export interface ReportCategoryRow {
  /** Nome da categoria ou "Sem categoria". */
  label: string;
  /** Cor da paleta (hex); nulo em "Sem categoria". */
  color: string | null;
  posts: number;
  engagement: number | null;
  engagementRate: number | null;
}

/** Linha da seção "Metas do mês" (MTA-02.3), na unidade da meta (taxa em percentual). */
export interface ReportGoalRow {
  metric: GoalMetric;
  target: number;
  /** Resultado do mês; nulo = sem dados. */
  current: number | null;
  achieved: boolean;
}

/** Tudo o que o PDF mostra, já calculado (o render não consulta nada). */
export interface MonthlyReportData {
  agencyName: string;
  /** PNG ou JPEG da agência; nulo → só o nome (decisão 2). */
  logo: Buffer | null;
  locationName: string;
  timezone: string;
  /** `AAAA-MM`. */
  month: string;
  generatedAt: Date;
  kpis: Record<ReportKpi, ReportKpiValue>;
  /** Alcance da conta por dia do mês (nulo = sem dado). */
  dailyReach: Array<{ date: string; reach: number | null }>;
  /** Visualizações da conta por dia do mês (nulo = sem dado; YouTube). */
  dailyViews: Array<{ date: string; views: number | null }>;
  /** Até 5, do maior engajamento para o menor. */
  topPosts: ReportTopPost[];
  /**
   * CAT-05.5: até 10 categorias por taxa e "Sem categoria" por último; vazio quando nenhum post
   * publicado do mês tem categoria (a tabela não aparece).
   */
  categories: ReportCategoryRow[];
  /** MTA-02.3: metas da sub-conta com o resultado do mês; vazio sem metas (a seção não aparece). */
  goals: ReportGoalRow[];
}

export const NO_POSTS_TEXT = 'Nenhum post publicado neste mês';
export const DAILY_TITLE = 'Alcance e visualizações diárias da conta';
export const NO_DAILY_TEXT = 'Sem dados diários da conta neste mês';
export const CATEGORIES_TITLE = 'Desempenho por categoria';
export const GOALS_TITLE = 'Metas do mês';
export const SOURCES_TEXT = 'dados de Instagram, Facebook, TikTok e YouTube';
const NO_VALUE = '—';

const integer = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const percent = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const monthName = new Intl.DateTimeFormat('pt-BR', { month: 'long', timeZone: 'UTC' });

/** Mesmos formatos da página Estatísticas (`metrics-format.ts` do web), na fonte padrão do PDF. */
export const formatCount = (value: number | null) => (value === null ? NO_VALUE : integer.format(value));
export const formatRate = (value: number | null) =>
  value === null ? NO_VALUE : `${percent.format(value * 100)}%`;
export function formatDelta(value: number | null): string {
  if (value === null) return NO_VALUE;
  const text = `${percent.format(Math.abs(value))}%`;
  // Helvetica (WinAnsi) não tem o sinal de menos tipográfico.
  if (value > 0) return `+${text}`;
  if (value < 0) return `-${text}`;
  return text;
}
export const formatKpi = (kpi: ReportKpi, value: number | null) =>
  kpi === 'engagementRate' ? formatRate(value) : formatCount(value);

/** `2027-03` → "março de 2027". */
export function monthLabel(month: string): string {
  const [year, m] = month.split('-').map(Number) as [number, number];
  return `${monthName.format(new Date(Date.UTC(year, m - 1, 1)))} de ${year}`;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "DD/MM/AAAA às HH:MM" no fuso. */
export function dateTimeLabel(instant: Date, timezone: string): string {
  const p = zonedParts(instant, timezone);
  return `${pad(p.day)}/${pad(p.month)}/${p.year} às ${pad(p.hour)}:${pad(p.minute)}`;
}

const COLORS = {
  text: '#1f2937',
  muted: '#6b7280',
  line: '#e5e7eb',
  box: '#f9fafb',
  bar: '#2563eb',
  barAlt: '#93c5fd',
  up: '#15803d',
  down: '#b91c1c',
};

const PAGE_MARGIN = 48;

type Align = 'left' | 'right' | 'center';

/**
 * Texto numa linha só, cortado com reticências quando não cabe na largura. Com `height`, o pdfkit
 * encerra a caixa em vez de abrir outra página.
 */
function line(
  doc: PDFKit.PDFDocument,
  text: string,
  x: number,
  y: number,
  options: { width: number; align?: Align },
) {
  doc.text(text, x, y, {
    width: options.width,
    align: options.align ?? 'left',
    height: doc.currentLineHeight(true) * 1.5,
    ellipsis: true,
  });
}

/**
 * Relatório mensal em PDF (REL-03.1, REL-03.3, seção 3.5): A4 retrato, uma página, com as fontes
 * padrão do pdfkit (Helvetica cobre os acentos do pt-BR). Função pura: recebe os dados prontos.
 */
export function renderMonthlyReport(data: MonthlyReportData): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margin: PAGE_MARGIN,
    info: {
      Title: `Relatório de ${monthLabel(data.month)} - ${data.locationName}`,
      Author: data.agencyName,
      CreationDate: data.generatedAt,
    },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const left = PAGE_MARGIN;
  const width = doc.page.width - PAGE_MARGIN * 2;
  let y = header(doc, data, left, width);
  y = kpiGrid(doc, data, left, y + 20, width);
  y = chart(doc, data, left, y + 24, width);
  y = topPosts(doc, data, left, y + 24, width);
  if (data.goals.length > 0) y = goals(doc, data, left, y + 24, width);
  categories(doc, data, left, y + 24, width);
  footer(doc, data, left, width);
  doc.end();
  return done;
}

function header(doc: PDFKit.PDFDocument, data: MonthlyReportData, left: number, width: number): number {
  const top = PAGE_MARGIN;
  const half = width / 2;
  let drewLogo = false;
  if (data.logo) {
    try {
      doc.image(data.logo, left, top, { fit: [140, 40] });
      drewLogo = true;
    } catch {
      // Arquivo que não é PNG/JPEG: cai no nome da agência (decisão 2).
    }
  }
  if (drewLogo) {
    doc.fillColor(COLORS.muted).font('Helvetica').fontSize(10);
    line(doc, data.agencyName, left, top + 46, { width: half });
  } else {
    doc.fillColor(COLORS.text).font('Helvetica-Bold').fontSize(16);
    line(doc, data.agencyName, left, top + 8, { width: half });
  }
  doc.fillColor(COLORS.text).font('Helvetica-Bold').fontSize(18);
  line(doc, data.locationName, left + half, top, { width: half, align: 'right' });
  doc.font('Helvetica').fontSize(11).fillColor(COLORS.muted);
  line(doc, `Relatório de ${monthLabel(data.month)}`, left + half, top + 26, { width: half, align: 'right' });
  const bottom = top + 66;
  doc
    .moveTo(left, bottom)
    .lineTo(left + width, bottom)
    .lineWidth(1)
    .strokeColor(COLORS.line)
    .stroke();
  return bottom;
}

function kpiGrid(doc: PDFKit.PDFDocument, data: MonthlyReportData, left: number, top: number, width: number) {
  const columns = 3;
  const gap = 12;
  const boxWidth = (width - gap * (columns - 1)) / columns;
  const boxHeight = 70;
  REPORT_KPIS.forEach((kpi, index) => {
    const x = left + (index % columns) * (boxWidth + gap);
    const y = top + Math.floor(index / columns) * (boxHeight + gap);
    const value = data.kpis[kpi];
    const inner = { width: boxWidth - 20 };
    doc.roundedRect(x, y, boxWidth, boxHeight, 6).fillColor(COLORS.box).fill();
    doc.fillColor(COLORS.muted).font('Helvetica').fontSize(9);
    line(doc, KPI_LABELS[kpi], x + 10, y + 10, inner);
    doc.fillColor(COLORS.text).font('Helvetica-Bold').fontSize(18);
    line(doc, formatKpi(kpi, value.value), x + 10, y + 25, inner);
    const delta = value.deltaPct;
    const color = delta === null || delta === 0 ? COLORS.muted : delta > 0 ? COLORS.up : COLORS.down;
    doc.fillColor(color).font('Helvetica').fontSize(9);
    line(doc, `${formatDelta(delta)} vs. mês anterior`, x + 10, y + 50, inner);
  });
  return top + boxHeight * 2 + gap;
}

/**
 * Alcance e visualizações diárias da conta (MTY-02.1), em barras lado a lado na mesma escala. Dia
 * sem valor fica sem barra, sem interpolar (MET-05.2); o texto de vazio só quando as duas faltam.
 */
function chart(doc: PDFKit.PDFDocument, data: MonthlyReportData, left: number, top: number, width: number) {
  doc.fillColor(COLORS.text).font('Helvetica-Bold').fontSize(12);
  line(doc, DAILY_TITLE, left, top, { width });
  legend(doc, left + width, top + 2);
  const chartTop = top + 22;
  const chartHeight = 140;
  const axisWidth = 44;
  const plotLeft = left + axisWidth;
  const plotWidth = width - axisWidth;
  const base = chartTop + chartHeight;
  const views = new Map(data.dailyViews.map((d) => [d.date, d.views]));
  const days = data.dailyReach.map((d) => ({ ...d, views: views.get(d.date) ?? null }));
  const max = Math.max(0, ...days.map((d) => Math.max(d.reach ?? 0, d.views ?? 0)));

  doc.font('Helvetica').fontSize(8).fillColor(COLORS.muted);
  line(doc, formatCount(max), left, chartTop - 3, { width: axisWidth - 6, align: 'right' });
  line(doc, '0', left, base - 6, { width: axisWidth - 6, align: 'right' });
  doc
    .moveTo(plotLeft, chartTop)
    .lineTo(plotLeft + plotWidth, chartTop)
    .lineWidth(0.5);
  doc.strokeColor(COLORS.line).stroke();
  doc
    .moveTo(plotLeft, base)
    .lineTo(plotLeft + plotWidth, base)
    .lineWidth(0.5);
  doc.strokeColor(COLORS.muted).stroke();

  const slot = days.length > 0 ? plotWidth / days.length : plotWidth;
  const barWidth = Math.max(0.5, (slot * 0.8) / 2);
  const bar = (value: number | null, x: number, color: string) => {
    if (max === 0 || value === null || value <= 0) return;
    const height = (value / max) * chartHeight;
    doc
      .rect(x, base - height, barWidth, height)
      .fillColor(color)
      .fill();
  };
  days.forEach((day, index) => {
    const x = plotLeft + index * slot + (slot - barWidth * 2) / 2;
    bar(day.reach, x, COLORS.bar);
    bar(day.views, x + barWidth, COLORS.barAlt);
    const dayOfMonth = Number(day.date.slice(8, 10));
    if (dayOfMonth === 1 || dayOfMonth % 5 === 0) {
      doc.fillColor(COLORS.muted).font('Helvetica').fontSize(7);
      line(doc, String(dayOfMonth), plotLeft + index * slot - 4, base + 4, {
        width: slot + 8,
        align: 'center',
      });
    }
  });
  if (max === 0) {
    doc.fillColor(COLORS.muted).font('Helvetica').fontSize(9);
    line(doc, NO_DAILY_TEXT, plotLeft, chartTop + chartHeight / 2 - 5, {
      width: plotWidth,
      align: 'center',
    });
  }
  return base + 16;
}

/** Legenda das duas séries, alinhada à direita do título. */
function legend(doc: PDFKit.PDFDocument, right: number, top: number) {
  const items = [
    { label: 'Alcance', color: COLORS.bar },
    { label: 'Visualizações', color: COLORS.barAlt },
  ];
  doc.font('Helvetica').fontSize(8);
  let x = right;
  for (const item of [...items].reverse()) {
    const textWidth = doc.widthOfString(item.label);
    x -= textWidth;
    doc.fillColor(COLORS.muted);
    line(doc, item.label, x, top, { width: textWidth + 2 });
    x -= 10;
    doc
      .rect(x, top + 1, 7, 7)
      .fillColor(item.color)
      .fill();
    x -= 12;
  }
}

function topPosts(
  doc: PDFKit.PDFDocument,
  data: MonthlyReportData,
  left: number,
  top: number,
  width: number,
) {
  doc.fillColor(COLORS.text).font('Helvetica-Bold').fontSize(12);
  line(doc, 'Top 5 posts por engajamento', left, top, { width });
  let y = top + 22;
  if (data.topPosts.length === 0) {
    doc.fillColor(COLORS.muted).font('Helvetica').fontSize(10);
    line(doc, NO_POSTS_TEXT, left, y, { width });
    return y + 16;
  }
  const columns: Array<{ title: string; width: number; align: Align }> = [
    { title: 'Data', width: 62, align: 'left' },
    { title: 'Rede', width: 62, align: 'left' },
    { title: 'Legenda', width: width - 62 - 62 - 86 - 70 - 80, align: 'left' },
    { title: 'Origem', width: 86, align: 'left' },
    { title: 'Alcance', width: 70, align: 'right' },
    { title: 'Engajamento', width: 80, align: 'right' },
  ];
  const row = (cells: string[], font: string, color: string) => {
    let x = left;
    doc.font(font).fontSize(9).fillColor(color);
    cells.forEach((cell, index) => {
      const column = columns[index]!;
      line(doc, cell, x + 2, y, { width: column.width - 4, align: column.align });
      x += column.width;
    });
    y += 18;
    doc
      .moveTo(left, y - 5)
      .lineTo(left + width, y - 5)
      .lineWidth(0.5)
      .strokeColor(COLORS.line)
      .stroke();
  };
  row(
    columns.map((c) => c.title),
    'Helvetica-Bold',
    COLORS.muted,
  );
  for (const post of data.topPosts) {
    const p = zonedParts(new Date(post.publishedAt), data.timezone);
    row(
      [
        `${pad(p.day)}/${pad(p.month)}/${p.year}`,
        PLATFORM_LABELS[post.platform],
        // Uma linha só: quebras de linha da legenda viram espaço.
        post.captionExcerpt.replace(/\s+/g, ' ').trim() || NO_VALUE,
        POST_ORIGIN_LABELS[post.origin],
        formatCount(post.reach),
        formatCount(post.engagement),
      ],
      'Helvetica',
      COLORS.text,
    );
  }
  return y;
}

/** Espaço livre até o rodapé (que fica acima da margem de baixo). */
const bottomLimit = (doc: PDFKit.PDFDocument) => doc.page.height - PAGE_MARGIN - 32;

/**
 * "Metas do mês" (MTA-02.3): cada meta, o resultado do mês e "Atingida" ou "Não atingida". Se não
 * couber no fim da página, vai para a seguinte, como a de categorias.
 */
function goals(doc: PDFKit.PDFDocument, data: MonthlyReportData, left: number, top: number, width: number) {
  const rowHeight = 18;
  const needed = 22 + rowHeight * (data.goals.length + 1);
  let y = top;
  if (y + needed > bottomLimit(doc)) {
    doc.addPage();
    y = PAGE_MARGIN;
  }
  doc.fillColor(COLORS.text).font('Helvetica-Bold').fontSize(12);
  line(doc, GOALS_TITLE, left, y, { width });
  y += 22;
  const columns: Array<{ title: string; width: number; align: Align }> = [
    { title: 'Indicador', width: width - 100 - 100 - 100, align: 'left' },
    { title: 'Resultado', width: 100, align: 'right' },
    { title: 'Meta', width: 100, align: 'right' },
    { title: 'Situação', width: 100, align: 'right' },
  ];
  const row = (cells: string[], font: string, colors: string[]) => {
    let x = left;
    doc.font(font).fontSize(9);
    cells.forEach((cell, index) => {
      const column = columns[index]!;
      doc.fillColor(colors[index] ?? COLORS.text);
      line(doc, cell, x + 2, y, { width: column.width - 4, align: column.align });
      x += column.width;
    });
    y += rowHeight;
    doc
      .moveTo(left, y - 5)
      .lineTo(left + width, y - 5)
      .lineWidth(0.5)
      .strokeColor(COLORS.line)
      .stroke();
  };
  row(
    columns.map((c) => c.title),
    'Helvetica-Bold',
    columns.map(() => COLORS.muted),
  );
  for (const goal of data.goals) {
    row(
      [
        GOAL_METRIC_LABELS[goal.metric],
        goal.current === null ? NO_VALUE : goalValueLabel(goal.metric, goal.current),
        goalValueLabel(goal.metric, goal.target),
        goal.achieved ? GOAL_RESULT_LABELS.achieved : GOAL_RESULT_LABELS.missed,
      ],
      'Helvetica',
      [COLORS.text, COLORS.text, COLORS.text, goal.achieved ? COLORS.up : COLORS.down],
    );
  }
  return y;
}

/**
 * "Desempenho por categoria" (CAT-05.5): categoria, posts, engajamento e taxa. Só quando há
 * categoria no mês; se não couber no fim da primeira página, vai para uma segunda.
 */
function categories(
  doc: PDFKit.PDFDocument,
  data: MonthlyReportData,
  left: number,
  top: number,
  width: number,
) {
  if (data.categories.length === 0) return;
  const rowHeight = 18;
  const needed = 22 + rowHeight * (data.categories.length + 1);
  let y = top;
  if (y + needed > bottomLimit(doc)) {
    doc.addPage();
    y = PAGE_MARGIN;
  }
  doc.fillColor(COLORS.text).font('Helvetica-Bold').fontSize(12);
  line(doc, CATEGORIES_TITLE, left, y, { width });
  y += 22;
  const columns: Array<{ title: string; width: number; align: Align }> = [
    { title: 'Categoria', width: width - 70 - 90 - 110, align: 'left' },
    { title: 'Posts', width: 70, align: 'right' },
    { title: 'Engajamento', width: 90, align: 'right' },
    { title: 'Taxa de engajamento', width: 110, align: 'right' },
  ];
  const row = (cells: string[], font: string, color: string, swatch: string | null = null) => {
    let x = left;
    doc.font(font).fontSize(9).fillColor(color);
    cells.forEach((cell, index) => {
      const column = columns[index]!;
      let indent = 0;
      if (index === 0 && swatch) {
        doc
          .rect(x + 2, y + 1, 7, 7)
          .fillColor(swatch)
          .fill();
        doc.fillColor(color);
        indent = 12;
      }
      line(doc, cell, x + 2 + indent, y, { width: column.width - 4 - indent, align: column.align });
      x += column.width;
    });
    y += rowHeight;
    doc
      .moveTo(left, y - 5)
      .lineTo(left + width, y - 5)
      .lineWidth(0.5)
      .strokeColor(COLORS.line)
      .stroke();
  };
  row(
    columns.map((c) => c.title),
    'Helvetica-Bold',
    COLORS.muted,
  );
  for (const category of data.categories) {
    row(
      [
        category.label,
        formatCount(category.posts),
        formatCount(category.engagement),
        formatRate(category.engagementRate),
      ],
      'Helvetica',
      COLORS.text,
      category.color,
    );
  }
}

function footer(doc: PDFKit.PDFDocument, data: MonthlyReportData, left: number, width: number) {
  doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8);
  // Acima da margem de baixo: texto abaixo dela faria o pdfkit abrir outra página.
  line(
    doc,
    `Gerado em ${dateTimeLabel(data.generatedAt, data.timezone)} (${data.timezone}) · ${SOURCES_TEXT}`,
    left,
    doc.page.height - PAGE_MARGIN - 20,
    { width, align: 'center' },
  );
}
