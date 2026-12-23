import {
  addDays,
  APPROVAL_FILTERS,
  CATEGORIES_PER_LOCATION_MAX,
  NO_CATEGORY,
  POST_ORIGINS,
  PostOriginEnum,
  TAG_FILTER_MAX,
  monthGrid,
  POST_STATUSES,
  PostStatusEnum,
  SearchTerm,
  SocialPlatformEnum,
  UuidSchema,
  weekStart,
  z,
  type ApprovalFilter,
  type CollabFilter,
  type PostOrigin,
  type PostStatus,
  type SocialPlatform,
} from '@crmsociais/shared';
import { COLLAB_URL_VALUES, readCollabParam } from '../collab';

/** Visões do calendário, como aparecem na URL (`?visao=`). */
export const CALENDAR_VIEWS = ['mes', 'semana', 'dia', 'lista'] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];
export const DEFAULT_VIEW: CalendarView = 'mes';

export const VIEW_LABEL: Readonly<Record<CalendarView, string>> = {
  mes: 'Mês',
  semana: 'Semana',
  dia: 'Dia',
  lista: 'Lista',
};

/** Teto do filtro de contas, o mesmo do `ListPostsQuery` e do `CalendarQuery`. */
export const MAX_ACCOUNT_FILTER = 25;

/** Estado do calendário: tudo o que vai na URL (CMP-03.3). */
export interface CalendarState {
  view: CalendarView;
  /** Dia de referência do período, `AAAA-MM-DD` no fuso da sub-conta. */
  date: string;
  status: PostStatus[];
  accountIds: string[];
  platform: SocialPlatform | null;
  /** "Aguardando aprovação" ou "Ajuste pedido" (APR-02.5). */
  approval: ApprovalFilter | null;
  /** "Em colaboração" (COL-04.2): `yes`, `no` ou todos. */
  collab: CollabFilter | null;
  /** Busca na legenda; só existe com 3 caracteres ou mais (CMP-03.2). */
  q: string | null;
  /** Categorias (ids ou `NONE` = "Sem categoria"), tags e origens (CAT-04.2). */
  categoryIds: string[];
  tagIds: string[];
  origins: PostOrigin[];
  page: number;
}

const splitCsv = (value: unknown) =>
  typeof value === 'string' ? value.split(',').filter((item) => item !== '') : value;
const unique = <T>(items: T[]) => [...new Set(items)];

/**
 * Cada campo tem o seu `.catch`: um valor inválido (editado à mão, de uma versão antiga, de outra
 * sub-conta) cai no padrão daquele campo sem derrubar os outros nem dar erro (CMP-03.4). Chaves
 * desconhecidas são ignoradas.
 */
const UrlSchema = z.object({
  visao: z.enum(CALENDAR_VIEWS).optional().catch(undefined),
  data: z.iso.date().optional().catch(undefined),
  status: z
    .preprocess(splitCsv, z.array(PostStatusEnum).max(POST_STATUSES.length))
    .transform(unique)
    .catch([]),
  contas: z.preprocess(splitCsv, z.array(UuidSchema).max(MAX_ACCOUNT_FILTER)).transform(unique).catch([]),
  rede: SocialPlatformEnum.nullable().catch(null),
  aprovacao: z.enum(APPROVAL_FILTERS).nullable().catch(null),
  q: SearchTerm.nullable().catch(null),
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
  pagina: z.coerce.number().int().min(1).max(100_000).catch(1),
});

/**
 * Lê o estado da URL. Sem `visao`, vale a última visão usada (`fallbackView`) e depois "Mês"
 * (CMP-01.4); sem `data`, hoje no fuso da sub-conta.
 */
export function readCalendarUrl(
  params: URLSearchParams,
  { today, fallbackView = DEFAULT_VIEW }: { today: string; fallbackView?: CalendarView },
): CalendarState {
  const raw = Object.fromEntries(
    [
      'visao',
      'data',
      'status',
      'contas',
      'rede',
      'aprovacao',
      'colab',
      'q',
      'categorias',
      'tags',
      'origens',
      'pagina',
    ].map((key) => [key, params.get(key) ?? undefined]),
  );
  const parsed = UrlSchema.parse(raw);
  return {
    view: parsed.visao ?? fallbackView,
    date: parsed.data ?? today,
    status: parsed.status,
    accountIds: parsed.contas,
    platform: parsed.rede,
    approval: parsed.aprovacao,
    collab: readCollabParam(params.get('colab')),
    q: parsed.q,
    categoryIds: parsed.categorias,
    tagIds: parsed.tags,
    origins: parsed.origens,
    page: parsed.pagina,
  };
}

/** Escreve o estado na URL: visão e data sempre (o link abre igual); filtros só quando há. */
export function calendarSearch(state: CalendarState): URLSearchParams {
  const params = new URLSearchParams({ visao: state.view, data: state.date });
  if (state.status.length > 0) params.set('status', state.status.join(','));
  if (state.accountIds.length > 0) params.set('contas', state.accountIds.join(','));
  if (state.platform) params.set('rede', state.platform);
  if (state.approval) params.set('aprovacao', state.approval);
  if (state.collab) params.set('colab', COLLAB_URL_VALUES[state.collab]);
  if (state.q) params.set('q', state.q);
  if (state.categoryIds.length > 0) params.set('categorias', state.categoryIds.join(','));
  if (state.tagIds.length > 0) params.set('tags', state.tagIds.join(','));
  if (state.origins.length > 0) params.set('origens', state.origins.join(','));
  if (state.page > 1) params.set('pagina', String(state.page));
  return params;
}

export const hasFilters = (state: CalendarState) =>
  state.status.length > 0 ||
  state.accountIds.length > 0 ||
  state.platform !== null ||
  state.approval !== null ||
  state.collab !== null ||
  state.q !== null ||
  state.categoryIds.length > 0 ||
  state.tagIds.length > 0 ||
  state.origins.length > 0;

/** "Limpar filtros": volta aos padrões e mantém visão e data (CMP-03.5). */
export const clearFilters = (state: CalendarState): CalendarState => ({
  ...state,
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

// ---------------------------------------------------------------------------------------------
// Última visão, por usuário e navegador (CMP-01.4)
// ---------------------------------------------------------------------------------------------

const viewKey = (userId: string) => `crm:calendar-view:${userId}`;

export function readLastView(userId: string | undefined): CalendarView | null {
  if (!userId) return null;
  try {
    const stored = localStorage.getItem(viewKey(userId));
    return CALENDAR_VIEWS.find((view) => view === stored) ?? null;
  } catch {
    return null;
  }
}

export function saveLastView(userId: string, view: CalendarView): void {
  try {
    localStorage.setItem(viewKey(userId), view);
  } catch {
    // Navegação privada ou cota cheia: a visão só não fica lembrada.
  }
}

// ---------------------------------------------------------------------------------------------
// Período de cada visão (datas do calendário, sem fuso)
// ---------------------------------------------------------------------------------------------

const firstOfMonth = (date: string) => `${date.slice(0, 7)}-01`;
const nextMonth = (date: string) => {
  const [year, month] = date.split('-').map(Number) as [number, number];
  return month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`;
};
const previousMonth = (date: string) => firstOfMonth(addDays(firstOfMonth(date), -1));

/** Intervalo inclusivo mostrado pela visão: o mês, a semana (domingo a sábado) ou o dia. */
export function calendarPeriod(view: CalendarView, date: string): { from: string; to: string } {
  if (view === 'dia') return { from: date, to: date };
  if (view === 'semana') {
    const from = weekStart(date);
    return { from, to: addDays(from, 6) };
  }
  return { from: firstOfMonth(date), to: addDays(nextMonth(date), -1) };
}

/**
 * Datas que a grade mostra e consulta: no Mês, as 6 semanas inteiras (de domingo a sábado, com os
 * dias dos meses vizinhos); na Semana e no Dia, o próprio período.
 */
export function calendarDates(view: Exclude<CalendarView, 'lista'>, date: string): string[] {
  if (view === 'mes') {
    const [year, month] = date.split('-').map(Number) as [number, number];
    return monthGrid(year, month);
  }
  const { from } = calendarPeriod(view, date);
  return Array.from({ length: view === 'semana' ? 7 : 1 }, (_, index) => addDays(from, index));
}

/** Data de referência do período anterior (`-1`) ou seguinte (`1`) (CMP-01.1). */
export function shiftPeriod(view: CalendarView, date: string, direction: 1 | -1): string {
  if (view === 'dia') return addDays(date, direction);
  if (view === 'semana') return addDays(date, 7 * direction);
  return direction === 1 ? nextMonth(date) : previousMonth(date);
}
