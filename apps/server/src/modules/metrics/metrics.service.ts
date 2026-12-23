import {
  type BreakdownDimension,
  type CategoryColor,
  deltaPct,
  EXPORT_MAX_ROWS,
  type LabelCategory,
  type LabelTag,
  NO_CATEGORY,
  NO_CATEGORY_LABEL,
  NO_TAG_LABEL,
  POST_ORIGIN_LABELS,
  type PostOrigin,
  type Kpi,
  KPIS,
  type KpiValue,
  METRIC_PLATFORMS,
  METRIC_STALE_HOURS,
  type MetricAlert,
  type MetricPlatform,
  type MetricsBreakdownGroup,
  type MetricsBreakdownQueryInput,
  type MetricsBreakdownResponse,
  type MetricsDailyResponse,
  type MetricsExportQueryInput,
  type MetricsFilterInput,
  type MetricsOverviewResponse,
  type MetricsPostItem,
  type MetricsPostsQueryInput,
  type MetricsPostsResponse,
  type MetricsRange,
  type MetricsSort,
  type MetricStage,
  type MetricTotals,
  type PostFormat,
  startOfDayInTimeZone,
} from '@crmsociais/shared';
import { Inject, Injectable } from '@nestjs/common';
import { collaboratorsSql, hasCollaboratorsSql } from '../../common/db/collab';
import { postOriginSql } from '../../common/db/post-origin';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { Prisma } from '../../generated/prisma/client';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { assertLabelFilterExists } from '../labels/label-store';
import { socialAccountNotFound } from '../posts/posts.errors';
import { thumbnailOf } from '../posts/post-view';
import { exportTooLarge } from '../reports/reports.errors';
import { POST_FORMAT_LABELS } from './metrics-csv';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const CAPTION_EXCERPT = 120;
/**
 * O CSV lê até `EXPORT_MAX_ROWS` numa transação só (contagem + linhas). O prazo padrão do Prisma
 * (5 s) virava 500 sob carga num recorte grande; a leitura é só de um tenant e o limite de linhas
 * já segura o custo.
 */
const EXPORT_TX = { maxWait: 5_000, timeout: 30_000 } as const;

/** Intervalo de instantes `[start, end)` do período no fuso da sub-conta. */
interface Window {
  from: string;
  to: string;
  start: Date;
  end: Date;
}

interface Scope {
  locationId: string;
  timezone: string;
  /** Contas filtradas (ids validados na sub-conta) ou `null` = todas. */
  accountIds: string[] | null;
  platforms: readonly MetricPlatform[];
  /** Categorias (ids validados na sub-conta) e/ou "Sem categoria"; `null` = todas (CAT-05.1). */
  categoryIds: string[] | null;
  noCategory: boolean;
  /** Tags (ids validados): o post entra se tiver qualquer uma; `null` = sem filtro. */
  tagIds: string[] | null;
  origins: readonly PostOrigin[] | null;
  /** "Em colaboração" (COL-04.2): o destino tem colaboradores; `null` = sem filtro. */
  collab: 'yes' | 'no' | null;
}

interface TotalsRow {
  posts: number;
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  engagement: number | null;
  rate_engagement: number | null;
  rate_base: number | null;
}

interface ItemRow {
  target_id: string;
  post_id: string;
  account_id: string;
  platform: MetricPlatform;
  format: PostFormat;
  published_at: Date;
  caption: string;
  permalink: string | null;
  stage: MetricStage | null;
  collected_at: Date | null;
  done: boolean;
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  engagement: number | null;
  engagement_rate: number | null;
  media_kind: string | null;
  media_key: string | null;
  origin: PostOrigin;
  category_id: string | null;
  category_name: string | null;
  category_color: CategoryColor | null;
  tags: LabelTag[];
  collaborators: string[];
}

interface ExportRowRaw {
  platform: MetricPlatform;
  format: PostFormat;
  published_at: Date;
  caption: string;
  permalink: string | null;
  collected_at: Date | null;
  account_name: string;
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  engagement: number | null;
  engagement_rate: number | null;
  origin: PostOrigin;
  category_name: string | null;
  tag_names: string[];
  collaborators: string[];
}

/** Uma linha do CSV ainda sem formatação; nulo = métrica ausente (célula vazia, REL-02.2). */
export interface MetricsExportRow {
  platform: MetricPlatform;
  format: PostFormat;
  publishedAt: Date;
  accountName: string;
  caption: string;
  permalink: string | null;
  collectedAt: Date | null;
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  engagement: number | null;
  /** Fração (0,0435), não porcentagem. */
  engagementRate: number | null;
  /** CAT-05.4: nome da categoria (nulo = sem categoria), tags por nome e origem. */
  categoryName: string | null;
  tagNames: string[];
  origin: PostOrigin;
  /** COL-04.2: colaboradores do destino, sem o `@`. */
  collaborators: string[];
}

export interface MetricsExport {
  locationName: string;
  timezone: string;
  rows: MetricsExportRow[];
}

/** Ordenação por lista fechada (MET-06.2, ADR-004): nada do cliente vira SQL. */
const SORT_SQL: Record<MetricsSort, Prisma.Sql> = {
  publishedAt: Prisma.sql`b.published_at`,
  reach: Prisma.sql`b.reach`,
  views: Prisma.sql`b.views`,
  likes: Prisma.sql`b.likes`,
  comments: Prisma.sql`b.comments`,
  shares: Prisma.sql`b.shares`,
  saves: Prisma.sql`b.saves`,
  engagement: Prisma.sql`b.engagement`,
  engagementRate: Prisma.sql`b.engagement_rate`,
};
const ORDER_SQL = { asc: Prisma.sql`ASC`, desc: Prisma.sql`DESC` } as const;

/** Soma de `int` vira `numeric`/`bigint`; `float8` volta como `number` (exato até 2^53). */
const num = (value: number | null) => (value === null ? null : Number(value));
const iso = (value: Date | null) => value?.toISOString() ?? null;

/** `YYYY-MM-DD` mais `days` dias (calendário, sem fuso). */
function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function windowOf(from: string, to: string, timezone: string): Window {
  return {
    from,
    to,
    start: startOfDayInTimeZone(from, timezone),
    end: startOfDayInTimeZone(to, timezone, 1),
  };
}

/**
 * Leitura das estatísticas (spec 04, seção 4.6). Uma CTE base (`baseCte`) alimenta os KPIs, a
 * linha de total, a página da tabela e o ranking (MET-07.1). Tudo sob RLS numa transação só de
 * leitura; o `locationId` nas consultas é a segunda barreira. Nada consulta a rede (MET-07.2).
 */
@Injectable()
export class MetricsService {
  constructor(
    private readonly prisma: AppPrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** MET-03.1, MET-03.2, MET-04.2–04.4, MET-07.1 */
  overview(locationId: string, filter: MetricsFilterInput): Promise<MetricsOverviewResponse> {
    return this.prisma.tenantTransaction(async (tx) => {
      const scope = await this.scopeOf(tx, locationId, filter);
      const days = Math.round((Date.parse(filter.to) - Date.parse(filter.from)) / DAY_MS) + 1;
      const range: MetricsRange = {
        from: filter.from,
        to: filter.to,
        previousFrom: addDays(filter.from, -days),
        previousTo: addDays(filter.from, -1),
      };
      const current = windowOf(range.from, range.to, scope.timezone);
      const previous = windowOf(range.previousFrom, range.previousTo, scope.timezone);

      // Em sequência: a transação tem uma conexão só (consultas paralelas no mesmo cliente `pg`
      // estão obsoletas).
      const now = await totalsOf(tx, scope, current);
      const before = await totalsOf(tx, scope, previous);
      const followersNow = await followersOf(tx, scope, current);
      const followersBefore = await followersOf(tx, scope, previous);
      const freshness = await freshnessOf(tx, scope, filter.accountIds !== undefined);

      const value = (kpi: Kpi, totals: MetricTotals, followers: FollowersRow): number | null => {
        if (kpi === 'followers') return followers.followers;
        if (kpi === 'followerGrowth') return followers.growth;
        return totals[kpi];
      };
      const kpis = Object.fromEntries(
        KPIS.map((kpi): [Kpi, KpiValue] => {
          const v = value(kpi, now, followersNow);
          const p = value(kpi, before, followersBefore);
          return [kpi, { value: v, previous: p, deltaPct: deltaPct(v, p) }];
        }),
      ) as Record<Kpi, KpiValue>;
      return { range, kpis, freshness };
    });
  }

  /** MET-05.1, MET-05.2 */
  daily(locationId: string, filter: MetricsFilterInput): Promise<MetricsDailyResponse> {
    return this.prisma.tenantTransaction(async (tx) => {
      const scope = await this.scopeOf(tx, locationId, filter);
      const window = windowOf(filter.from, filter.to, scope.timezone);
      const rows = await tx.$queryRaw<
        Array<{
          date: string;
          posts: number;
          engagement: number;
          followers: number | null;
          account_reach: number | null;
          account_views: number | null;
        }>
      >`
        ${baseCte(scope, window)},
        days AS (
          SELECT d::date AS day
          FROM generate_series(${window.from}::timestamp, ${window.to}::timestamp, interval '1 day') AS d
        ),
        per_day AS (
          SELECT (b.published_at AT TIME ZONE ${scope.timezone})::date AS day,
                 count(*)::int AS posts,
                 coalesce(sum(b.engagement), 0)::float8 AS engagement
          FROM base b GROUP BY 1
        ),
        account_days AS (
          SELECT a.date AS day,
                 sum(a.followers)::float8 AS followers,
                 sum(a.reach)::float8 AS account_reach,
                 sum(a.views)::float8 AS account_views
          FROM account_metrics_daily a
          WHERE ${accountMetricsWhere(scope, Prisma.sql`a`)}
            AND a.date BETWEEN ${window.from}::date AND ${window.to}::date
          GROUP BY 1
        )
        SELECT to_char(days.day, 'YYYY-MM-DD') AS date,
               coalesce(p.posts, 0) AS posts,
               coalesce(p.engagement, 0) AS engagement,
               ad.followers, ad.account_reach, ad.account_views
        FROM days
        LEFT JOIN per_day p ON p.day = days.day
        LEFT JOIN account_days ad ON ad.day = days.day
        ORDER BY days.day`;
      return {
        days: rows.map((row) => ({
          date: row.date,
          posts: row.posts,
          engagement: Number(row.engagement),
          followers: num(row.followers),
          accountReach: num(row.account_reach),
          accountViews: num(row.account_views),
        })),
      };
    });
  }

  /** MET-03.3, MET-06.1–06.3, MET-07.1 */
  posts(locationId: string, query: MetricsPostsQueryInput): Promise<MetricsPostsResponse> {
    return this.prisma.tenantTransaction(async (tx) => {
      const scope = await this.scopeOf(tx, locationId, query);
      const window = windowOf(query.from, query.to, scope.timezone);
      const totals = await totalsOf(tx, scope, window);
      const sort = SORT_SQL[query.sort];
      const order = ORDER_SQL[query.order];
      const rows = await tx.$queryRaw<ItemRow[]>`
        ${baseCte(scope, window)}
        SELECT b.target_id, b.post_id, b.account_id, b.platform::text AS platform, b.format::text AS format,
               b.published_at, b.caption, b.permalink, b.stage::text AS stage, b.collected_at,
               b.done, b.views, b.reach, b.likes, b.comments, b.shares, b.saves,
               b.engagement::float8 AS engagement, b.engagement_rate,
               fm.kind::text AS media_kind, fm.storage_key AS media_key,
               b.origin, b.category_id, c.name AS category_name, c.color::text AS category_color,
               ${tagsJson(scope)} AS tags, b.collaborators
        FROM base b
        ${categoryJoin(scope)}
        LEFT JOIN LATERAL (
          SELECT a.kind, a.storage_key FROM post_media pm
          JOIN assets a ON a.id = pm.asset_id AND a.location_id = pm.location_id
          WHERE pm.post_id = b.post_id AND pm.location_id = ${scope.locationId}::uuid
          ORDER BY pm.position LIMIT 1
        ) fm ON true
        ORDER BY ${sort} ${order} NULLS LAST, b.published_at DESC, b.target_id
        LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`;
      const mediaUrl = this.env.MEDIA_PUBLIC_URL;
      const items: MetricsPostItem[] = rows.map((row) => ({
        targetId: row.target_id,
        postId: row.post_id,
        accountId: row.account_id,
        platform: row.platform,
        format: row.format,
        publishedAt: row.published_at.toISOString(),
        captionExcerpt: [...row.caption].slice(0, CAPTION_EXCERPT).join(''),
        thumbnail:
          row.media_kind && row.media_key
            ? thumbnailOf({ asset: { kind: row.media_kind, storageKey: row.media_key } }, mediaUrl)
            : null,
        permalink: row.permalink,
        stage: row.stage,
        collectedAt: iso(row.collected_at),
        done: row.done,
        views: row.views,
        reach: row.reach,
        likes: row.likes,
        comments: row.comments,
        shares: row.shares,
        saves: row.saves,
        engagement: num(row.engagement),
        engagementRate: num(row.engagement_rate),
        category: categoryOf(row),
        tags: row.tags,
        origin: row.origin,
        // HIS-02.9: o selo "Publicado na rede" na tabela e no ranking.
        native: row.origin === 'NATIVE',
        collaborators: row.collaborators,
      }));
      return { items, total: totals.posts, totals };
    });
  }

  /**
   * REL-02.1, REL-02.3, REL-02.4: linhas do CSV da mesma base da tabela, sem paginação. Conta antes
   * e recusa acima de `EXPORT_MAX_ROWS`, sem carregar o recorte grande.
   */
  exportRows(locationId: string, filter: MetricsExportQueryInput): Promise<MetricsExport> {
    return this.prisma.tenantTransaction(async (tx) => {
      const scope = await this.scopeOf(tx, locationId, filter);
      const window = windowOf(filter.from, filter.to, scope.timezone);
      const [counted] = await tx.$queryRaw<Array<{ total: number }>>`
        ${baseCte(scope, window)}
        SELECT count(*)::int AS total FROM base b`;
      if (counted!.total > EXPORT_MAX_ROWS) throw exportTooLarge(counted!.total);

      const sort = SORT_SQL[filter.sort];
      const order = ORDER_SQL[filter.order];
      const rows = await tx.$queryRaw<ExportRowRaw[]>`
        ${baseCte(scope, window)}
        SELECT b.platform::text AS platform, b.format::text AS format, b.published_at, b.caption,
               b.permalink, b.collected_at, s.name AS account_name,
               b.views, b.reach, b.likes, b.comments, b.shares, b.saves,
               b.engagement::float8 AS engagement, b.engagement_rate,
               b.origin, c.name AS category_name, b.collaborators,
               coalesce((
                 SELECT array_agg(tg.name ORDER BY tg.name_key, tg.id)
                 FROM post_tag_links l
                 JOIN post_tags tg ON tg.id = l.tag_id AND tg.location_id = l.location_id
                 WHERE l.post_id = b.post_id AND l.location_id = ${scope.locationId}::uuid
               ), '{}'::text[]) AS tag_names
        FROM base b
        JOIN social_accounts s ON s.id = b.account_id AND s.location_id = ${scope.locationId}::uuid
        ${categoryJoin(scope)}
        ORDER BY ${sort} ${order} NULLS LAST, b.published_at DESC, b.target_id`;
      const { name } = await tx.location.findFirstOrThrow({
        where: { id: locationId },
        select: { name: true },
      });
      return {
        locationName: name,
        timezone: scope.timezone,
        rows: rows.map((row) => ({
          platform: row.platform,
          format: row.format,
          publishedAt: row.published_at,
          accountName: row.account_name,
          caption: row.caption,
          permalink: row.permalink,
          collectedAt: row.collected_at,
          views: row.views,
          reach: row.reach,
          likes: row.likes,
          comments: row.comments,
          shares: row.shares,
          saves: row.saves,
          engagement: num(row.engagement),
          engagementRate: num(row.engagement_rate),
          categoryName: row.category_name,
          tagNames: row.tag_names,
          origin: row.origin,
          collaborators: row.collaborators,
        })),
      };
    }, EXPORT_TX);
  }

  /**
   * CAT-05.2, CAT-05.3: a mesma base dos KPIs agrupada pela dimensão. Categoria, origem e formato
   * particionam a base (a soma dos grupos = `total`); na tag, um destino conta em cada tag do post
   * (`overlapping`). Grupos só com posts publicados, por taxa de engajamento (desc, nulos por último).
   */
  breakdown(locationId: string, query: MetricsBreakdownQueryInput): Promise<MetricsBreakdownResponse> {
    return this.prisma.tenantTransaction(async (tx) => {
      const scope = await this.scopeOf(tx, locationId, query);
      const window = windowOf(query.from, query.to, scope.timezone);
      const total = await totalsOf(tx, scope, window);
      const dimension = query.dimension;
      const rows = await tx.$queryRaw<Array<TotalsRow & BreakdownKeyRow>>`
        ${baseCte(scope, window)}
        SELECT ${BREAKDOWN_SQL[dimension].select(scope)}, ${TOTALS_SQL}
        FROM base b
        ${BREAKDOWN_SQL[dimension].join(scope)}
        GROUP BY 1, 2, 3`;
      const groups: MetricsBreakdownGroup[] = rows.map((row) => ({
        key: row.group_key,
        label: breakdownLabel(dimension, row),
        ...(dimension === 'CATEGORY' && row.group_color && { color: row.group_color }),
        totals: totalsFromRow(row),
      }));
      groups.sort(byRateDesc);
      return { dimension, groups, total, overlapping: dimension === 'TAG' };
    });
  }

  /** Fuso da sub-conta e contas do filtro; conta de outra sub-conta → 404 (MET-08.2). */
  private async scopeOf(tx: TenantTx, locationId: string, filter: MetricsFilterInput): Promise<Scope> {
    const { timezone } = await tx.location.findFirstOrThrow({
      where: { id: locationId },
      select: { timezone: true },
    });
    if (filter.accountIds) {
      const found = await tx.socialAccount.count({ where: { locationId, id: { in: filter.accountIds } } });
      if (found !== filter.accountIds.length) throw socialAccountNotFound();
    }
    // CAT-06.2: categoria ou tag de outra sub-conta (ou apagada) no filtro → 404.
    await assertLabelFilterExists(tx, locationId, filter);
    const categoryIds = filter.categoryIds?.filter((id) => id !== NO_CATEGORY) ?? null;
    return {
      locationId,
      timezone,
      accountIds: filter.accountIds ?? null,
      platforms: filter.platforms ?? METRIC_PLATFORMS,
      categoryIds,
      noCategory: filter.categoryIds?.includes(NO_CATEGORY) ?? false,
      tagIds: filter.tagIds ?? null,
      origins: filter.origins ?? null,
      collab: filter.collab ?? null,
    };
  }
}

/**
 * A base única (MET-07.1): destinos `PUBLISHED` das redes filtradas publicados no período (fuso
 * da sub-conta), de posts não apagados (MET-01.8), com o último valor coletado (MET-04.4).
 * `base` é a base do engajamento (spec 10, seção 2): alcance quando > 0, senão visualizações
 * quando > 0, senão nula (`engagementBaseOf` do shared); a taxa por post é `engagement ÷ base`.
 */
function baseCte(scope: Scope, window: Window): Prisma.Sql {
  const accounts = scope.accountIds
    ? Prisma.sql`AND t.account_id IN (${Prisma.join(scope.accountIds.map((id) => Prisma.sql`${id}::uuid`))})`
    : Prisma.empty;
  const origin = postOriginSql(Prisma.sql`p`);
  return Prisma.sql`
    WITH base AS (
      SELECT t.id AS target_id, t.post_id, t.account_id, t.platform, t.format, t.published_at, t.permalink,
             coalesce(t.caption_override, p.caption) AS caption,
             p.category_id, ${origin} AS origin, ${collaboratorsSql(Prisma.sql`t`)} AS collaborators,
             m.stage, m.collected_at, coalesce(m.done, false) AS done,
             m.views, m.reach, m.likes, m.comments, m.shares, m.saves,
             e.engagement, eb.base,
             CASE WHEN eb.base IS NOT NULL AND e.engagement IS NOT NULL
                  THEN e.engagement::float8 / eb.base END AS engagement_rate
      FROM post_targets t
      JOIN posts p ON p.id = t.post_id AND p.location_id = t.location_id
      LEFT JOIN post_metrics m ON m.target_id = t.id AND m.location_id = t.location_id
      CROSS JOIN LATERAL (
        SELECT CASE WHEN m.likes IS NULL AND m.comments IS NULL AND m.shares IS NULL AND m.saves IS NULL
                    THEN NULL
                    ELSE coalesce(m.likes, 0)::bigint + coalesce(m.comments, 0) + coalesce(m.shares, 0)
                         + coalesce(m.saves, 0) END AS engagement
      ) e
      CROSS JOIN LATERAL (
        SELECT CASE WHEN m.reach > 0 THEN m.reach WHEN m.views > 0 THEN m.views END AS base
      ) eb
      WHERE t.location_id = ${scope.locationId}::uuid
        AND t.status = 'PUBLISHED'
        AND t.platform::text IN (${Prisma.join([...scope.platforms])})
        AND t.published_at >= ${window.start.toISOString()}::timestamptz
        AND t.published_at < ${window.end.toISOString()}::timestamptz
        AND p.deleted_at IS NULL
        ${accounts}
        ${labelFilterSql(scope, origin)}
        ${collabFilterSql(scope)}
    )`;
}

/** COL-04.2: nas Estatísticas, o filtro vale por destino (a linha da tabela). */
function collabFilterSql(scope: Scope): Prisma.Sql {
  if (scope.collab === null) return Prisma.empty;
  const has = hasCollaboratorsSql(Prisma.sql`t`);
  return scope.collab === 'yes' ? Prisma.sql`AND ${has}` : Prisma.sql`AND NOT ${has}`;
}

/**
 * Filtros de categoria, tag e origem (CAT-05.1) sobre `posts p`: categoria por `category_id`
 * (com "Sem categoria" = nulo), tag por `EXISTS` nos links (qualquer uma) e origem pela expressão
 * do ADR-028. Só ids já validados e valores de `z.enum` entram, sempre como parâmetros.
 */
function labelFilterSql(scope: Scope, origin: Prisma.Sql): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  if (scope.categoryIds !== null) {
    const options: Prisma.Sql[] = [];
    if (scope.categoryIds.length > 0)
      options.push(Prisma.sql`p.category_id IN (${uuidList(scope.categoryIds)})`);
    if (scope.noCategory) options.push(Prisma.sql`p.category_id IS NULL`);
    parts.push(Prisma.sql`AND (${Prisma.join(options, ' OR ')})`);
  }
  if (scope.tagIds) {
    parts.push(Prisma.sql`AND EXISTS (
      SELECT 1 FROM post_tag_links l
      WHERE l.post_id = p.id AND l.location_id = p.location_id AND l.tag_id IN (${uuidList(scope.tagIds)})
    )`);
  }
  if (scope.origins) {
    parts.push(Prisma.sql`AND ${origin} IN (${Prisma.join([...scope.origins])})`);
  }
  return parts.length > 0 ? Prisma.join(parts, ' ') : Prisma.empty;
}

const uuidList = (ids: readonly string[]) => Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));

/** Categoria do post (`b.category_id`) na sub-conta, como `c`. */
const categoryJoin = (scope: Scope) =>
  Prisma.sql`LEFT JOIN post_categories c ON c.id = b.category_id AND c.location_id = ${scope.locationId}::uuid`;

/** Tags do post de `b`, por nome, como JSON `[{ id, name }]`. */
const tagsJson = (scope: Scope) => Prisma.sql`coalesce((
  SELECT json_agg(json_build_object('id', tg.id, 'name', tg.name) ORDER BY tg.name_key, tg.id)
  FROM post_tag_links l
  JOIN post_tags tg ON tg.id = l.tag_id AND tg.location_id = l.location_id
  WHERE l.post_id = b.post_id AND l.location_id = ${scope.locationId}::uuid
), '[]'::json)`;

function categoryOf(row: ItemRow): LabelCategory | null {
  return row.category_id && row.category_name && row.category_color
    ? { id: row.category_id, name: row.category_name, color: row.category_color }
    : null;
}

interface BreakdownKeyRow {
  group_key: string | null;
  group_name: string | null;
  group_color: CategoryColor | null;
}

/**
 * Agrupamento de cada dimensão (lista fechada por `z.enum`, ADR-004): três colunas
 * (`group_key`, `group_name`, `group_color`) e a junção que a dimensão precisa.
 */
const BREAKDOWN_SQL: Record<
  BreakdownDimension,
  { select: (scope: Scope) => Prisma.Sql; join: (scope: Scope) => Prisma.Sql }
> = {
  CATEGORY: {
    select: () =>
      Prisma.sql`b.category_id::text AS group_key, c.name AS group_name, c.color::text AS group_color`,
    join: categoryJoin,
  },
  TAG: {
    select: () => Prisma.sql`tg.id::text AS group_key, tg.name AS group_name, NULL::text AS group_color`,
    join: (scope) => Prisma.sql`
      LEFT JOIN post_tag_links l ON l.post_id = b.post_id AND l.location_id = ${scope.locationId}::uuid
      LEFT JOIN post_tags tg ON tg.id = l.tag_id AND tg.location_id = l.location_id`,
  },
  ORIGIN: {
    select: () => Prisma.sql`b.origin AS group_key, NULL::text AS group_name, NULL::text AS group_color`,
    join: () => Prisma.empty,
  },
  FORMAT: {
    select: () =>
      Prisma.sql`b.format::text AS group_key, NULL::text AS group_name, NULL::text AS group_color`,
    join: () => Prisma.empty,
  },
};

function breakdownLabel(dimension: BreakdownDimension, row: BreakdownKeyRow): string {
  switch (dimension) {
    case 'CATEGORY':
      return row.group_key === null ? NO_CATEGORY_LABEL : (row.group_name ?? NO_CATEGORY_LABEL);
    case 'TAG':
      return row.group_key === null ? NO_TAG_LABEL : (row.group_name ?? NO_TAG_LABEL);
    case 'ORIGIN':
      return POST_ORIGIN_LABELS[row.group_key as PostOrigin];
    case 'FORMAT':
      return POST_FORMAT_LABELS[row.group_key as PostFormat];
  }
}

/** Taxa desc (nulas por último), depois mais posts e o rótulo (ordem estável). */
function byRateDesc(a: MetricsBreakdownGroup, b: MetricsBreakdownGroup): number {
  const ra = a.totals.engagementRate;
  const rb = b.totals.engagementRate;
  if (ra !== rb) {
    if (ra === null) return 1;
    if (rb === null) return -1;
    return rb - ra;
  }
  return b.totals.posts - a.totals.posts || a.label.localeCompare(b.label, 'pt-BR');
}

/** KPIs de soma e a linha de total, da mesma base (MET-07.1). */
async function totalsOf(tx: TenantTx, scope: Scope, window: Window): Promise<MetricTotals> {
  const [row] = await tx.$queryRaw<TotalsRow[]>`
    ${baseCte(scope, window)}
    SELECT ${TOTALS_SQL}
    FROM base b`;
  return totalsFromRow(row!);
}

/** Agregados dos totais sobre `base b` (KPIs, linha de total e grupos do breakdown). */
const TOTALS_SQL = Prisma.sql`count(*)::int AS posts,
           sum(b.views)::float8 AS views,
           sum(b.reach)::float8 AS reach,
           sum(b.likes)::float8 AS likes,
           sum(b.comments)::float8 AS comments,
           sum(b.shares)::float8 AS shares,
           sum(b.saves)::float8 AS saves,
           sum(b.engagement)::float8 AS engagement,
           coalesce(sum(b.engagement) FILTER (WHERE b.base > 0), 0)::float8 AS rate_engagement,
           sum(b.base) FILTER (WHERE b.base > 0)::float8 AS rate_base`;

function totalsFromRow(r: TotalsRow): MetricTotals {
  const rateBase = num(r.rate_base);
  return {
    posts: r.posts,
    views: num(r.views),
    reach: num(r.reach),
    likes: num(r.likes),
    comments: num(r.comments),
    shares: num(r.shares),
    saves: num(r.saves),
    engagement: num(r.engagement),
    // Σ engajamento ÷ Σ base, só dos posts com base > 0 (spec 10, seção 2; MTY-03.2).
    engagementRate: rateBase && rateBase > 0 ? Number(r.rate_engagement) / rateBase : null,
  };
}

/** Filtro das contas nas tabelas por conta (`alias.account_id`). */
/**
 * Números de conta (seguidores, alcance e visualizações do dia): sem filtro de contas, as
 * desconectadas ficam de fora (a foto antiga delas inflaria o total); pedidas pelo id, entram,
 * como no frescor.
 */
function accountStatusFilter(scope: Scope, alias: Prisma.Sql): Prisma.Sql {
  return scope.accountIds ? Prisma.empty : Prisma.sql`AND ${alias}.status <> 'DISCONNECTED'`;
}

function accountMetricsWhere(scope: Scope, alias: Prisma.Sql): Prisma.Sql {
  const accounts = scope.accountIds
    ? Prisma.sql`AND ${alias}.account_id IN (${Prisma.join(scope.accountIds.map((id) => Prisma.sql`${id}::uuid`))})`
    : Prisma.empty;
  return Prisma.sql`${alias}.location_id = ${scope.locationId}::uuid
    AND EXISTS (
      SELECT 1 FROM social_accounts s
      WHERE s.id = ${alias}.account_id AND s.location_id = ${alias}.location_id
        AND s.platform::text IN (${Prisma.join([...scope.platforms])})
        ${accountStatusFilter(scope, Prisma.sql`s`)}
    )
    ${accounts}`;
}

interface FollowersRow {
  followers: number | null;
  growth: number | null;
}

/** Seguidores: soma da última foto ≤ fim; crescimento só das contas com foto ≤ início e ≤ fim. */
async function followersOf(tx: TenantTx, scope: Scope, window: Window): Promise<FollowersRow> {
  const accounts = scope.accountIds
    ? Prisma.sql`AND s.id IN (${Prisma.join(scope.accountIds.map((id) => Prisma.sql`${id}::uuid`))})`
    : Prisma.empty;
  const [row] = await tx.$queryRaw<FollowersRow[]>`
    SELECT sum(e.followers)::float8 AS followers,
           sum(e.followers - st.followers)::float8 AS growth
    FROM social_accounts s
    LEFT JOIN LATERAL (
      SELECT d.followers FROM account_metrics_daily d
      WHERE d.account_id = s.id AND d.location_id = s.location_id AND d.followers IS NOT NULL
        AND d.date <= ${window.to}::date
      ORDER BY d.date DESC LIMIT 1
    ) e ON true
    LEFT JOIN LATERAL (
      SELECT d.followers FROM account_metrics_daily d
      WHERE d.account_id = s.id AND d.location_id = s.location_id AND d.followers IS NOT NULL
        AND d.date <= ${window.from}::date
      ORDER BY d.date DESC LIMIT 1
    ) st ON true
    WHERE s.location_id = ${scope.locationId}::uuid
      AND s.platform::text IN (${Prisma.join([...scope.platforms])})
      ${accountStatusFilter(scope, Prisma.sql`s`)}
      ${accounts}`;
  return { followers: num(row!.followers), growth: num(row!.growth) };
}

/**
 * Frescor (MET-03.1, MET-03.2, MTY-03.4): contas do filtro (as quatro redes); desconectadas só quando pedidas pelo id.
 * `oldestSuccessAt` = a sincronização bem-sucedida mais antiga entre as não desconectadas.
 */
async function freshnessOf(tx: TenantTx, scope: Scope, explicitAccounts: boolean) {
  const accounts = await tx.socialAccount.findMany({
    where: {
      locationId: scope.locationId,
      platform: { in: [...scope.platforms] },
      ...(scope.accountIds && { id: { in: scope.accountIds } }),
      ...(!explicitAccounts && { status: { not: 'DISCONNECTED' } }),
    },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, platform: true, status: true, connectedAt: true },
  });
  const syncs = await tx.metricSync.findMany({
    where: { locationId: scope.locationId, accountId: { in: accounts.map((a) => a.id) } },
    select: { accountId: true, lastSuccessAt: true, lastError: true },
  });
  const syncOf = new Map(syncs.map((s) => [s.accountId, s]));
  const staleBefore = Date.now() - METRIC_STALE_HOURS * HOUR_MS;

  let oldest: Date | null = null;
  const list = accounts.map((account) => {
    const sync = syncOf.get(account.id);
    const lastSuccessAt = sync?.lastSuccessAt ?? null;
    if (account.status !== 'DISCONNECTED' && lastSuccessAt && (!oldest || lastSuccessAt < oldest)) {
      oldest = lastSuccessAt;
    }
    let alert: MetricAlert | null = null;
    if (account.status === 'NEEDS_REAUTH') alert = 'NEEDS_REAUTH';
    else if (account.status === 'DISCONNECTED') alert = 'DISCONNECTED';
    else if (sync?.lastError === 'PERMISSION_MISSING') alert = 'PERMISSION_MISSING';
    // Conta nova ainda sem coleta conta a partir da conexão, para não acusar logo de cara.
    else if ((lastSuccessAt ?? account.connectedAt).getTime() < staleBefore) alert = 'STALE';
    else if (sync?.lastError === 'RATE_LIMITED' || sync?.lastError === 'TEMPORARY') alert = sync.lastError;
    return {
      accountId: account.id,
      name: account.name,
      platform: account.platform as MetricPlatform,
      lastSuccessAt: iso(lastSuccessAt),
      alert,
    };
  });
  return { oldestSuccessAt: iso(oldest), accounts: list };
}
