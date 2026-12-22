/** Categorias, tags e origem dos posts (spec 12): limites, paleta, origens, `labelKey` e erros pt-BR. */
import { normalizeSearch } from './search.js';

/** Tamanho do nome de categoria e de tag (CAT-01.1, CAT-02.1). */
export const LABEL_NAME_MAX = 40;
/** Categorias por sub-conta, arquivadas incluídas (CAT-01.4). */
export const CATEGORIES_PER_LOCATION_MAX = 50;
/** Tags por sub-conta (CAT-02.3). */
export const TAGS_PER_LOCATION_MAX = 500;
/** Tags por post (CAT-02.3) e por pedido de `tags/resolve` e `ADD_TAGS`. */
export const TAGS_PER_POST_MAX = 10;
/** Tags num filtro de calendário, lista ou métricas (seção 3.3). */
export const TAG_FILTER_MAX = 20;
/** Literal do filtro de categoria para "Sem categoria" (CAT-04.2). */
export const NO_CATEGORY = 'NONE';
/** Separador de várias tags na coluna `tags` da importação (CAT-03.4). */
export const IMPORT_TAG_SEPARATOR = '|';

/**
 * Chave de comparação de um nome de categoria ou tag (seção 3.3): minúsculas, sem acentos, sem
 * espaços nas pontas e com os espaços internos colapsados. Grava `name_key` (unicidade sem
 * diferenciar maiúsculas nem acentos) e casa os nomes da importação CSV.
 */
export function labelKey(name: string): string {
  return normalizeSearch(name).trim().replace(/\s+/g, ' ');
}

/** Tira `#` do começo de uma tag digitada ("#cardiologia" → "cardiologia", CAT-02.1). */
export function stripTagHash(name: string): string {
  return name.trim().replace(/^#+/, '').trim();
}

/** Tags da célula `tags` do CSV: separadas por `|`, sem `#` inicial, sem vazias e sem repetir pela chave. */
export function splitImportTags(value: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of value.split(IMPORT_TAG_SEPARATOR)) {
    const name = stripTagHash(raw);
    const key = labelKey(name);
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    tags.push(name);
  }
  return tags;
}

// ---------------------------------------------------------------------------------------------
// Paleta das categorias (decisão 5)
// ---------------------------------------------------------------------------------------------

/** Paleta fixa de 8 cores (enum `category_color`). */
export const CATEGORY_COLORS = [
  'SLATE',
  'RED',
  'ORANGE',
  'AMBER',
  'GREEN',
  'TEAL',
  'BLUE',
  'PURPLE',
] as const;
export type CategoryColor = (typeof CATEGORY_COLORS)[number];

export const CATEGORY_COLOR_LABELS: Readonly<Record<CategoryColor, string>> = Object.freeze({
  SLATE: 'Cinza',
  RED: 'Vermelho',
  ORANGE: 'Laranja',
  AMBER: 'Âmbar',
  GREEN: 'Verde',
  TEAL: 'Verde-azulado',
  BLUE: 'Azul',
  PURPLE: 'Roxo',
});

/**
 * Cor de cada categoria em hexadecimal (tons 600 do Tailwind, contraste ≥ 3:1 com o fundo branco
 * como elemento gráfico), para a bolinha, o cartão, o gráfico e o PDF. O nome vai sempre junto em
 * texto ou no rótulo acessível: a cor nunca é a única pista.
 */
export const CATEGORY_COLOR_HEX: Readonly<Record<CategoryColor, string>> = Object.freeze({
  SLATE: '#475569',
  RED: '#dc2626',
  ORANGE: '#ea580c',
  AMBER: '#d97706',
  GREEN: '#16a34a',
  TEAL: '#0d9488',
  BLUE: '#2563eb',
  PURPLE: '#9333ea',
});

// ---------------------------------------------------------------------------------------------
// Origem do post (CAT-03.6, ADR-028)
// ---------------------------------------------------------------------------------------------

/**
 * Origem deduzida das colunas do post, na precedência Publicado na rede → Fila → Recorrente → CSV →
 * Composer. `NATIVE` (spec 15, HIS-02.6) é o post importado da rede (`posts.native`).
 */
export const POST_ORIGINS = ['COMPOSER', 'CSV', 'RECURRING', 'QUEUE', 'NATIVE'] as const;
export type PostOrigin = (typeof POST_ORIGINS)[number];

export const POST_ORIGIN_LABELS: Readonly<Record<PostOrigin, string>> = Object.freeze({
  COMPOSER: 'Composer',
  CSV: 'Importação CSV',
  RECURRING: 'Recorrente',
  QUEUE: 'Fila',
  NATIVE: 'Publicado na rede',
});

/**
 * Mesma regra da expressão SQL do servidor (`postOriginSql`), para o web e os testes: `native`,
 * depois `queue_id`, `series_id` e `import_id`; nenhum = Composer. Post nativo nunca tem as outras
 * três colunas (CHECK da spec 15).
 */
export function postOriginOf(post: {
  native?: boolean;
  queueId: string | null;
  seriesId: string | null;
  importId: string | null;
}): PostOrigin {
  if (post.native === true) return 'NATIVE';
  if (post.queueId !== null) return 'QUEUE';
  if (post.seriesId !== null) return 'RECURRING';
  if (post.importId !== null) return 'CSV';
  return 'COMPOSER';
}

// ---------------------------------------------------------------------------------------------
// "Desempenho por" (CAT-05.2)
// ---------------------------------------------------------------------------------------------

export const BREAKDOWN_DIMENSIONS = ['CATEGORY', 'TAG', 'ORIGIN', 'FORMAT'] as const;
export type BreakdownDimension = (typeof BREAKDOWN_DIMENSIONS)[number];

export const BREAKDOWN_DIMENSION_LABELS: Readonly<Record<BreakdownDimension, string>> = Object.freeze({
  CATEGORY: 'Categoria',
  TAG: 'Tag',
  ORIGIN: 'Origem',
  FORMAT: 'Formato',
});

/** Rótulo dos grupos sem chave (`key: null`). */
export const NO_CATEGORY_LABEL = 'Sem categoria';
export const NO_TAG_LABEL = 'Sem tag';
/** Nota da aba Tag (CAT-05.3). */
export const BREAKDOWN_TAG_OVERLAP_NOTE = 'Um post com várias tags conta em cada uma.';

// ---------------------------------------------------------------------------------------------
// Erros de domínio (seção 3.3)
// ---------------------------------------------------------------------------------------------

export const LABEL_ERROR_CODES = Object.freeze([
  'CATEGORY_NOT_FOUND',
  'CATEGORY_NAME_TAKEN',
  'CATEGORY_LIMIT_REACHED',
  'CATEGORY_ARCHIVED',
  'TAG_NOT_FOUND',
  'TAG_NAME_TAKEN',
  'TAG_LIMIT_REACHED',
] as const);
export type LabelErrorCode = (typeof LABEL_ERROR_CODES)[number];

/** Status HTTP de cada erro (seção 3.3). */
export const LABEL_ERROR_STATUS: Readonly<Record<LabelErrorCode, 404 | 409 | 422>> = Object.freeze({
  CATEGORY_NOT_FOUND: 404,
  CATEGORY_NAME_TAKEN: 409,
  CATEGORY_LIMIT_REACHED: 409,
  CATEGORY_ARCHIVED: 422,
  TAG_NOT_FOUND: 404,
  TAG_NAME_TAKEN: 409,
  TAG_LIMIT_REACHED: 409,
});

export const LABEL_ERROR_MESSAGES: Readonly<Record<LabelErrorCode, string>> = Object.freeze({
  CATEGORY_NOT_FOUND: 'Não encontramos esta categoria. Ela pode ter sido apagada.',
  CATEGORY_NAME_TAKEN: 'Já existe uma categoria com este nome nesta sub-conta.',
  CATEGORY_LIMIT_REACHED: `Esta sub-conta já tem ${CATEGORIES_PER_LOCATION_MAX} categorias, o máximo permitido.`,
  CATEGORY_ARCHIVED: 'Esta categoria está arquivada. Desarquive-a para usar em posts.',
  TAG_NOT_FOUND: 'Não encontramos esta tag. Ela pode ter sido apagada.',
  TAG_NAME_TAKEN: 'Já existe uma tag com este nome nesta sub-conta.',
  TAG_LIMIT_REACHED: `Esta sub-conta já tem ${TAGS_PER_LOCATION_MAX} tags, o máximo permitido.`,
});

/** Mensagem do 400 `VALIDATION_ERROR` de mais de 10 tags num post (CAT-02.3). */
export const TAGS_PER_POST_MESSAGE = `Um post pode ter no máximo ${TAGS_PER_POST_MAX} tags.`;
