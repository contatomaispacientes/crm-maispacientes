import {
  addDays,
  CATEGORIES_PER_LOCATION_MAX,
  METRIC_PLATFORMS,
  MetricPlatformEnum,
  METRICS_MAX_RANGE_DAYS,
  MetricsSortEnum,
  NO_CATEGORY,
  POST_ORIGINS,
  PostOriginEnum,
  TAG_FILTER_MAX,
  UuidSchema,
  z,
  type MetricPlatform,
  type CollabFilter,
  type MetricsSort,
  type PostOrigin,
} from '@crmsociais/shared';
import { COLLAB_URL_VALUES, readCollabParam } from '@/features/posts/collab';

/** Período padrão ao abrir sem datas na URL. */
export const DEFAULT_PRESET_DAYS = 30;
/** Teto do filtro de contas, o mesmo do `MetricsFilter`. */
export const MAX_ACCOUNT_FILTER = 25;

/** Estado da página Estatísticas: tudo o que vai na URL (MET-04.1). */
export interface MetricsState {
  /** Dias `AAAA-MM-DD` no fuso da sub-conta, inclusivos. */
  from: string;
  to: string;
  accountIds: string[];
  platforms: MetricPlatform[];
  /** Ids de categoria ou `NONE` ("Sem categoria"), CAT-05.1. */
  categoryIds: string[];
  tagIds: string[];
  origins: PostOrigin[];
  /** "Em colaboração" (COL-04.2): `yes`, `no` ou todos. */
  collab: CollabFilter | null;
  sort: MetricsSort;
  order: 'asc' | 'desc';
  page: number;
}

const DAY_MS = 86_400_000;
const splitCsv = (value: unknown) =>
  typeof value === 'string' ? value.split(',').filter((item) => item !== '') : value;
const unique = <T>(items: T[]) => [...new Set(items)];

/** Quantos dias o intervalo tem, contando as duas pontas. */
export const rangeDays = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;

/** Intervalo válido para a API: início ≤ fim e no máximo 93 dias (MET-04.1). */
export const isValidRange = (from: string, to: string) =>
  from <= to && rangeDays(from, to) <= METRICS_MAX_RANGE_DAYS;

/** Últimos `days` dias, terminando hoje. */
export const presetRange = (days: number, today: string) => ({
  from: addDays(today, -(days - 1)),
  to: today,
});

/**
 * Cada campo tem o seu `.catch`: um valor inválido (editado à mão, de outra sub-conta) cai no
 * padrão sem derrubar os outros. Chaves desconhecidas são ignoradas.
 */
const UrlSchema = z.object({
  de: z.iso.date().optional().catch(undefined),
  ate: z.iso.date().optional().catch(undefined),
  contas: z.preprocess(splitCsv, z.array(UuidSchema).max(MAX_ACCOUNT_FILTER)).transform(unique).catch([]),
  redes: z
    .preprocess(splitCsv, z.array(MetricPlatformEnum).max(METRIC_PLATFORMS.length))
    .transform(unique)
    .catch([]),
  categorias: z
    .preprocess(
      splitCsv,
      z.array(z.union([UuidSchema, z.literal(NO_CATEGORY)])).max(CATEGORIES_PER_LOCATION_MAX + 1),
    )
    .transform(unique)
    .catch([]),
  tags: z.preprocess(splitCsv, z.array(UuidSchema).max(TAG_FILTER_MAX)).transform(unique).catch([]),
  origens: z
    .preprocess(splitCsv, z.array(PostOriginEnum).max(POST_ORIGINS.length))
    .transform(unique)
    .catch([]),
  ordem: MetricsSortEnum.catch('publishedAt'),
  dir: z.enum(['asc', 'desc']).catch('desc'),
  pagina: z.coerce.number().int().min(1).max(100_000).catch(1),
});

/** Lê o estado da URL. Sem período válido, vale o padrão de 30 dias até hoje. */
export function readMetricsUrl(params: URLSearchParams, today: string): MetricsState {
  const raw = Object.fromEntries(
    ['de', 'ate', 'contas', 'redes', 'categorias', 'tags', 'origens', 'ordem', 'dir', 'pagina'].map((key) => [
      key,
      params.get(key) ?? undefined,
    ]),
  );
  const parsed = UrlSchema.parse(raw);
  const range =
    parsed.de && parsed.ate && isValidRange(parsed.de, parsed.ate)
      ? { from: parsed.de, to: parsed.ate }
      : presetRange(DEFAULT_PRESET_DAYS, today);
  return {
    ...range,
    accountIds: parsed.contas,
    platforms: parsed.redes,
    categoryIds: parsed.categorias,
    tagIds: parsed.tags,
    origins: parsed.origens,
    collab: readCollabParam(params.get('colab')),
    sort: parsed.ordem,
    order: parsed.dir,
    page: parsed.pagina,
  };
}

/** Escreve o estado na URL: período sempre (o link abre igual); o resto só fora do padrão. */
export function metricsSearch(state: MetricsState): URLSearchParams {
  const params = new URLSearchParams({ de: state.from, ate: state.to });
  if (state.accountIds.length > 0) params.set('contas', state.accountIds.join(','));
  if (state.platforms.length > 0) params.set('redes', state.platforms.join(','));
  if (state.categoryIds.length > 0) params.set('categorias', state.categoryIds.join(','));
  if (state.tagIds.length > 0) params.set('tags', state.tagIds.join(','));
  if (state.origins.length > 0) params.set('origens', state.origins.join(','));
  if (state.collab) params.set('colab', COLLAB_URL_VALUES[state.collab]);
  if (state.sort !== 'publishedAt') params.set('ordem', state.sort);
  if (state.order !== 'desc') params.set('dir', state.order);
  if (state.page > 1) params.set('pagina', String(state.page));
  return params;
}

/** Preset que o período atual representa, ou `null` (personalizado). */
export function activePreset(
  state: Pick<MetricsState, 'from' | 'to'>,
  today: string,
  presets: readonly number[],
) {
  if (state.to !== today) return null;
  return presets.find((days) => presetRange(days, today).from === state.from) ?? null;
}
