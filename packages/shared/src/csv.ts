/** Importação de posts por CSV (spec 06, LOP-04): leitura do arquivo e mapeamento das colunas. */
import type { WallTime } from './date.js';
import type { PostFormat } from './posts.js';
import { normalizeSearch } from './search.js';
import type { SocialPlatform } from './social.js';

/** Tamanho máximo do arquivo (LOP-04.1). */
export const IMPORT_MAX_BYTES = 1_048_576;
/** Linhas de dados por arquivo, sem contar o cabeçalho (LOP-04.1). */
export const IMPORT_MAX_ROWS = 500;
/** Separador de várias contas numa célula (LOP-04.2). */
export const IMPORT_ACCOUNT_SEPARATOR = '|';

export class CsvParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CsvParseError';
  }
}

/** Delimitador pelo que aparece mais na primeira linha, fora de aspas (`;` no empate). */
function detectDelimiter(text: string): ';' | ',' {
  let semicolons = 0;
  let commas = 0;
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === '\n' || char === '\r')) break;
    else if (!quoted && char === ';') semicolons += 1;
    else if (!quoted && char === ',') commas += 1;
  }
  return commas > semicolons ? ',' : ';';
}

/**
 * CSV no formato RFC 4180 (LOP-04.1): campos entre aspas com aspas duplicadas e quebras de linha,
 * fim de linha LF ou CRLF, BOM tirado, separador `;` ou `,` detectado no cabeçalho. Linhas
 * totalmente vazias são ignoradas. Aspas sem fechar lançam `CsvParseError`.
 */
export function parseCsv(text: string): string[][] {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const delimiter = detectDelimiter(source);
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  let fieldStarted = false;

  const endField = () => {
    record.push(field);
    field = '';
    fieldStarted = false;
  };
  const endRecord = () => {
    endField();
    if (!(record.length === 1 && record[0] === '')) records.push(record);
    record = [];
  };

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (quoted) {
      if (char !== '"') field += char;
      else if (source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else quoted = false;
      continue;
    }
    if (char === '"' && !fieldStarted) {
      quoted = true;
      fieldStarted = true;
    } else if (char === delimiter) endField();
    else if (char === '\r') {
      if (source[index + 1] === '\n') index += 1;
      endRecord();
    } else if (char === '\n') endRecord();
    else {
      field += char;
      fieldStarted = true;
    }
  }
  if (quoted) throw new CsvParseError('O arquivo tem aspas sem fechar');
  if (field !== '' || fieldStarted || record.length > 0) endRecord();
  return records;
}

/** Colunas da importação, com os nomes do contrato (`ImportRow`). */
export const IMPORT_COLUMNS = [
  'date',
  'time',
  'accounts',
  'caption',
  'firstComment',
  'format',
  // Spec 12 (CAT-03.4).
  'category',
  'tags',
] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];
export const IMPORT_REQUIRED_COLUMNS: readonly ImportColumn[] = ['date', 'time', 'accounts', 'caption'];

/** Nome da coluna no modelo e nas mensagens. */
export const IMPORT_COLUMN_LABELS: Readonly<Record<ImportColumn, string>> = Object.freeze({
  date: 'data',
  time: 'hora',
  accounts: 'contas',
  caption: 'legenda',
  firstComment: 'primeiro_comentario',
  format: 'formato',
  category: 'categoria',
  tags: 'tags',
});

const HEADER_SYNONYMS: Readonly<Record<string, ImportColumn>> = Object.freeze({
  date: 'date',
  data: 'date',
  time: 'time',
  hora: 'time',
  horario: 'time',
  accounts: 'accounts',
  contas: 'accounts',
  conta: 'accounts',
  caption: 'caption',
  legenda: 'caption',
  texto: 'caption',
  first_comment: 'firstComment',
  primeiro_comentario: 'firstComment',
  comentario: 'firstComment',
  format: 'format',
  formato: 'format',
  categoria: 'category',
  category: 'category',
  tags: 'tags',
  etiquetas: 'tags',
});

/** Minúsculas, sem acentos, espaços e hífens viram `_` ("Primeiro comentário" → `primeiro_comentario`). */
const normalizeHeader = (header: string) =>
  normalizeSearch(header.trim())
    .replace(/[\s-]+/g, '_')
    .replace(/^_+|_+$/g, '');

export interface ImportHeaderMap {
  /** Índice de cada coluna reconhecida no arquivo (a primeira, se repetir). */
  columns: Partial<Record<ImportColumn, number>>;
  /** Obrigatórias que faltam (LOP-04.3). */
  missing: ImportColumn[];
}

/** Mapeia o cabeçalho, sem diferenciar maiúsculas nem acentos, com os sinônimos aceitos (LOP-04.1). */
export function mapImportHeader(headers: readonly string[]): ImportHeaderMap {
  const columns: Partial<Record<ImportColumn, number>> = {};
  headers.forEach((header, index) => {
    const column = HEADER_SYNONYMS[normalizeHeader(header)];
    if (column && columns[column] === undefined) columns[column] = index;
  });
  return { columns, missing: IMPORT_REQUIRED_COLUMNS.filter((column) => columns[column] === undefined) };
}

/** Linha do arquivo como texto cru; `line` é o número do registro no arquivo (cabeçalho = 1). */
export interface ImportRowData {
  line: number;
  date: string;
  time: string;
  accounts: string;
  caption: string;
  firstComment: string;
  format: string;
  /** Spec 12 (CAT-03.4): vazio quando a coluna não existe. */
  category: string;
  tags: string;
}

export type ReadImportCsvResult = { ok: true; rows: ImportRowData[] } | { ok: false; message: string };

/**
 * Lê o texto do arquivo até as linhas cruas (LOP-04.1, LOP-04.3): CSV legível, cabeçalho com as
 * colunas obrigatórias, de 1 a `IMPORT_MAX_ROWS` linhas de dados. A validação de cada linha é da api.
 */
export function readImportCsv(text: string): ReadImportCsvResult {
  let records: string[][];
  try {
    records = parseCsv(text);
  } catch (error) {
    if (error instanceof CsvParseError)
      return { ok: false, message: `Não foi possível ler o arquivo: ${error.message}` };
    throw error;
  }
  const [header, ...data] = records;
  if (!header) return { ok: false, message: 'O arquivo está vazio' };
  const { columns, missing } = mapImportHeader(header);
  if (missing.length > 0) {
    const names = missing.map((column) => IMPORT_COLUMN_LABELS[column]).join(', ');
    return { ok: false, message: `Faltam colunas obrigatórias: ${names}` };
  }
  if (data.length === 0) return { ok: false, message: 'O arquivo não tem linhas de dados' };
  if (data.length > IMPORT_MAX_ROWS) {
    return { ok: false, message: `O arquivo pode ter no máximo ${IMPORT_MAX_ROWS} linhas de dados` };
  }
  const cell = (record: string[], column: ImportColumn) => {
    const index = columns[column];
    return index === undefined ? '' : (record[index] ?? '').trim();
  };
  return {
    ok: true,
    rows: data.map((record, index) => ({
      line: index + 2,
      date: cell(record, 'date'),
      time: cell(record, 'time'),
      accounts: cell(record, 'accounts'),
      caption: record[columns.caption!] ?? '',
      firstComment: cell(record, 'firstComment'),
      format: cell(record, 'format'),
      category: cell(record, 'category'),
      tags: cell(record, 'tags'),
    })),
  };
}

/** Formatos aceitos na coluna `formato` (sem acento e sem diferenciar maiúsculas). */
export const IMPORT_FORMATS: Readonly<Record<string, PostFormat>> = Object.freeze({
  foto: 'PHOTO',
  carrossel: 'CAROUSEL',
  reel: 'REEL',
  texto: 'TEXT',
  link: 'LINK',
  video: 'VIDEO',
});

/** Formato da linha vazia, por rede (seção 3.5). */
export const DEFAULT_IMPORT_FORMAT: Readonly<Record<SocialPlatform, PostFormat>> = Object.freeze({
  FACEBOOK: 'TEXT',
  INSTAGRAM: 'PHOTO',
  TIKTOK: 'VIDEO',
  YOUTUBE: 'VIDEO',
});

/**
 * Formato da célula: `null` = vazio (vale o padrão de cada rede); `undefined` = valor não aceito.
 */
export function parseImportFormat(value: string): PostFormat | null | undefined {
  const normalized = normalizeSearch(value.trim());
  if (normalized === '') return null;
  return IMPORT_FORMATS[normalized];
}

/** Contas da célula, separadas por `|`, sem `@` inicial e sem vazias. */
export function splitImportAccounts(value: string): string[] {
  return value
    .split(IMPORT_ACCOUNT_SEPARATOR)
    .map((item) => item.trim().replace(/^@+/, '').trim())
    .filter((item) => item !== '');
}

/** Forma de comparação de um nome ou @usuário de conta: minúsculas e sem acentos. */
export const normalizeAccountName = (value: string) => normalizeSearch(value.trim());

/**
 * Data `DD/MM/AAAA` e hora `HH:MM` (aceita `H:MM`) como horário de parede; `null` se não for uma
 * data e hora que existem no calendário.
 */
export function parseImportDateTime(date: string, time: string): WallTime | null {
  const dateMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date.trim());
  const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!dateMatch || !timeMatch) return null;
  const [day, month, year] = [Number(dateMatch[1]), Number(dateMatch[2]), Number(dateMatch[3])];
  const [hour, minute] = [Number(timeMatch[1]), Number(timeMatch[2])];
  if (hour > 23 || minute > 59 || month < 1 || month > 12 || day < 1) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day, hour, minute };
}

/** Conteúdo do "Baixar modelo" (LOP-04.7), com uma linha de exemplo. */
export const IMPORT_TEMPLATE_CSV =
  'data;hora;contas;legenda;primeiro_comentario;formato;categoria;tags\r\n' +
  '20/01/2027;09:00;@minhaclinica|Minha Clínica;"Legenda do post, pode ter ; e quebras de linha";Primeiro comentário opcional;foto;;cardiologia|prevencao\r\n';
