import {
  formatDecimalBr,
  PLATFORM_LABELS,
  POST_ORIGIN_LABELS,
  type PostFormat,
  toCsv,
  zonedParts,
} from '@crmsociais/shared';
import type { MetricsExport } from './metrics.service';

/** REL-02.1: início da legenda no arquivo. */
const CAPTION_MAX = 200;

/** Rótulos pt-BR dos formatos (CSV e grupos do "Desempenho por"). */
export const POST_FORMAT_LABELS: Readonly<Record<PostFormat, string>> = {
  PHOTO: 'Foto',
  CAROUSEL: 'Carrossel',
  REEL: 'Reel',
  TEXT: 'Texto',
  LINK: 'Link',
  VIDEO: 'Vídeo',
};

/** Colunas na ordem de REL-02.1, mais categoria, tags e origem (CAT-05.4) e colaboradores (COL-04.2) no fim. */
export const METRICS_CSV_HEADER = [
  'Data e hora',
  'Rede',
  'Conta',
  'Formato',
  'Legenda',
  'Link',
  'Visualizações',
  'Alcance',
  'Curtidas',
  'Comentários',
  'Compartilhamentos',
  'Salvamentos',
  'Engajamento',
  'Taxa de engajamento (%)',
  'Coleta',
  'Categoria',
  'Tags',
  'Origem',
  'Colaboradores',
] as const;

/** Separador das tags na célula: o mesmo `|` da importação CSV (CAT-03.4), com espaços. */
const TAGS_SEPARATOR = ' | ';

const pad = (n: number) => String(n).padStart(2, '0');

/** `DD/MM/AAAA HH:MM` no fuso da sub-conta. */
function localDateTime(instant: Date, timeZone: string): string {
  const p = zonedParts(instant, timeZone);
  return `${pad(p.day)}/${pad(p.month)}/${p.year} ${pad(p.hour)}:${pad(p.minute)}`;
}

/** Contagem inteira sem separador de milhar; ausente vira célula vazia, nunca zero (REL-02.2). */
const count = (value: number | null) => (value === null ? '' : String(value));

/** REL-02.1, REL-02.2, REL-02.5: o arquivo inteiro (BOM, `;`, CRLF, fórmulas escapadas pelo `toCsv`). */
export function metricsCsv({ rows, timezone }: MetricsExport): string {
  return toCsv([
    [...METRICS_CSV_HEADER],
    ...rows.map((row) => [
      localDateTime(row.publishedAt, timezone),
      PLATFORM_LABELS[row.platform],
      row.accountName,
      POST_FORMAT_LABELS[row.format],
      [...row.caption].slice(0, CAPTION_MAX).join(''),
      row.permalink ?? '',
      count(row.views),
      count(row.reach),
      count(row.likes),
      count(row.comments),
      count(row.shares),
      count(row.saves),
      count(row.engagement),
      row.engagementRate === null ? '' : formatDecimalBr(row.engagementRate * 100, 2),
      row.collectedAt ? localDateTime(row.collectedAt, timezone) : '',
      row.categoryName ?? '',
      row.tagNames.join(TAGS_SEPARATOR),
      POST_ORIGIN_LABELS[row.origin],
      row.collaborators.map((handle) => `@${handle}`).join(' '),
    ]),
  ]);
}

/** Nome da sub-conta em minúsculas, sem acentos nem símbolos (cabeçalho seguro). */
export function slugOf(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return slug || 'sub-conta';
}

/** `estatisticas-<sub-conta-slug>-<de>-<ate>.csv` (seção 3.4). */
export const metricsCsvFileName = (locationName: string, from: string, to: string) =>
  `estatisticas-${slugOf(locationName)}-${from}-${to}.csv`;
