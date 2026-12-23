import {
  APPROVAL_FILTER_STATUSES,
  CALENDAR_MAX_ITEMS,
  type CalendarItem,
  type CalendarQueryInput,
  type CalendarResponse,
  type ConflictsQueryInput,
  normalizeSearch,
  POST_CONFLICT_WINDOW_MIN,
  type PostConflict,
  type PostTargetStatus,
  collaboratorsOf,
  startOfDayInTimeZone,
} from '@crmsociais/shared';
import { postCollabFilterSql } from '../../common/db/collab';
import { Inject, Injectable } from '@nestjs/common';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { Prisma } from '../../generated/prisma/client';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { captionPreview, thumbnailOf } from './post-view';
import { escapeLike } from '../../common/db/escape-like';
import {
  assertLabelFilterExists,
  LABELS_SELECT,
  labelFilterSql,
  labelsOf,
  originOf,
} from '../labels/label-store';

const WINDOW_MS = POST_CONFLICT_WINDOW_MIN * 60_000;
/** Regra 2.5: destinos que ainda vão sair ou já saíram; rascunho, cancelado e falho não conflitam. */
const NOT_CONFLICTING: PostTargetStatus[] = ['CANCELED', 'DRAFT', 'FAILED'];
const RESCHEDULABLE: ReadonlySet<PostTargetStatus> = new Set(['SCHEDULED', 'ON_HOLD']);
const IN_FLIGHT: ReadonlySet<PostTargetStatus> = new Set(['QUEUED', 'PUBLISHING', 'RETRYING']);

interface Range {
  start: Date;
  end: Date;
}

/**
 * Calendário da sub-conta (spec 03, Regra 2): posts no intervalo do fuso da sub-conta, contagem por
 * dia e conflitos entre posts da mesma conta. Tudo numa transação só de leitura, sob RLS; o
 * `locationId` nas consultas é a segunda barreira.
 */
@Injectable()
export class CalendarService {
  constructor(
    private readonly prisma: AppPrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** CMP-01.1–01.3, CMP-02.1–02.5, CMP-03.1, CMP-03.2, CMP-NF1, CAT-04.2. */
  query(locationId: string, query: CalendarQueryInput): Promise<CalendarResponse> {
    return this.prisma.tenantTransaction(async (tx) => {
      const { timezone } = await tx.location.findFirstOrThrow({
        where: { id: locationId },
        select: { timezone: true },
      });
      // CAT-06.2: categoria ou tag de outra sub-conta (ou apagada) no filtro → 404.
      await assertLabelFilterExists(tx, locationId, query);
      const range: Range = {
        start: startOfDayInTimeZone(query.from, timezone),
        end: startOfDayInTimeZone(query.to, timezone, 1),
      };
      const where = filtersSql(locationId, range, query);

      // Passo 3: ordem por `at` e `id`, com um a mais para saber se passou do teto.
      const page = await tx.$queryRaw<{ id: string }[]>`
        SELECT p.id FROM posts p WHERE ${where}
        ORDER BY coalesce(p.scheduled_at, p.planned_at), p.id
        LIMIT ${CALENDAR_MAX_ITEMS + 1}`;
      const truncated = page.length > CALENDAR_MAX_ITEMS;
      const ids = page.slice(0, CALENDAR_MAX_ITEMS).map((row) => row.id);

      // Passo 4: mesmos filtros, sem o teto.
      const days = await tx.$queryRaw<{ date: string; count: number }[]>`
        SELECT to_char(date_trunc('day', coalesce(p.scheduled_at, p.planned_at) AT TIME ZONE ${timezone}),
                       'YYYY-MM-DD') AS date,
               count(*)::int AS count
        FROM posts p WHERE ${where}
        GROUP BY 1 ORDER BY 1`;

      const [posts, conflicting] = await Promise.all([
        this.loadItems(tx, locationId, ids),
        conflictingPosts(tx, locationId, range),
      ]);
      const items = ids.flatMap((id) => {
        const item = posts.get(id);
        return item ? [{ ...item, conflict: conflicting.has(id) }] : [];
      });
      return { timezone, items, truncated, days };
    });
  }

  /** CMP-02.5: posts das contas escolhidas a menos de 60 min do horário, sem o próprio post. */
  conflicts(locationId: string, query: ConflictsQueryInput): Promise<PostConflict[]> {
    const at = new Date(query.at);
    return this.prisma.tenantTransaction(async (tx) => {
      const targets = await tx.postTarget.findMany({
        where: {
          locationId,
          accountId: { in: query.accountIds },
          status: { notIn: NOT_CONFLICTING },
          runAt: { gt: new Date(at.getTime() - WINDOW_MS), lt: new Date(at.getTime() + WINDOW_MS) },
          post: {
            deletedAt: null,
            isSeriesTemplate: false,
            ...(query.excludePostId && { id: { not: query.excludePostId } }),
          },
        },
        orderBy: [{ runAt: 'asc' }, { id: 'asc' }],
        select: { postId: true, accountId: true, runAt: true, post: { select: { caption: true } } },
      });
      return targets.map((t) => ({
        postId: t.postId,
        accountId: t.accountId,
        at: t.runAt!.toISOString(),
        captionPreview: captionPreview(t.post.caption),
      }));
    });
  }

  /** Passo 3, segunda consulta: os posts da página com a primeira mídia, a contagem e os destinos. */
  private async loadItems(
    tx: TenantTx,
    locationId: string,
    ids: string[],
  ): Promise<Map<string, Omit<CalendarItem, 'conflict'>>> {
    if (ids.length === 0) return new Map();
    const rows = await tx.post.findMany({
      where: { id: { in: ids }, locationId, deletedAt: null, isSeriesTemplate: false },
      select: {
        id: true,
        status: true,
        caption: true,
        scheduledAt: true,
        plannedAt: true,
        seriesId: true,
        queueId: true,
        importId: true,
        native: true,
        approvalStatus: true,
        // Cor da categoria no cartão e tags (CAT-04.1).
        ...LABELS_SELECT,
        media: {
          orderBy: { position: 'asc' },
          take: 1,
          select: { asset: { select: { kind: true, storageKey: true } } },
        },
        _count: { select: { media: true } },
        targets: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            accountId: true,
            platform: true,
            status: true,
            holdReason: true,
            failureReason: true,
            permalink: true,
            options: true,
          },
        },
      },
    });
    const mediaUrl = this.env.MEDIA_PUBLIC_URL;
    const items = new Map<string, Omit<CalendarItem, 'conflict'>>();
    for (const post of rows) {
      // Sem horário depois da primeira consulta (escrita concorrente entre as duas): fica de fora.
      const at = post.scheduledAt ?? post.plannedAt;
      if (!at) continue;
      items.set(post.id, {
        id: post.id,
        status: post.status,
        at: at.toISOString(),
        // Só rascunho é "pretendido": um post todo cancelado também fica sem `scheduled_at`.
        isPlanned: post.scheduledAt === null && post.status === 'DRAFT',
        captionPreview: captionPreview(post.caption),
        thumbnail: thumbnailOf(post.media[0], mediaUrl),
        mediaCount: post._count.media,
        targets: post.targets.map(({ options, ...target }) => ({
          ...target,
          collaborators: collaboratorsOf(options),
        })),
        seriesId: post.seriesId,
        queueId: post.queueId,
        approvalStatus: post.approvalStatus,
        labels: labelsOf(post),
        origin: originOf(post),
        native: post.native,
        // Regra 2.6 (Regra 2.1 da spec 02): há o que mover e nada saiu para publicação.
        reschedulable:
          post.targets.some((t) => RESCHEDULABLE.has(t.status)) &&
          !post.targets.some((t) => IN_FLIGHT.has(t.status)),
      });
    }
    return items;
  }
}

/** Passo 2: intervalo pelo `at` e os filtros, só com valores parametrizados (ADR-004). */
function filtersSql(locationId: string, { start, end }: Range, query: CalendarQueryInput): Prisma.Sql {
  // Instantes em ISO com fuso e `::timestamptz`: não dependem do `TimeZone` da sessão.
  const from = Prisma.sql`${start.toISOString()}::timestamptz`;
  const to = Prisma.sql`${end.toISOString()}::timestamptz`;
  const parts = [
    Prisma.sql`p.location_id = ${locationId}::uuid`,
    Prisma.sql`p.deleted_at IS NULL`,
    // LOP-02: o post-modelo da série nunca aparece (nem na contagem por dia).
    Prisma.sql`NOT p.is_series_template`,
    Prisma.sql`((p.scheduled_at >= ${from} AND p.scheduled_at < ${to})
      OR (p.scheduled_at IS NULL AND p.planned_at >= ${from} AND p.planned_at < ${to}))`,
  ];
  if (query.status) parts.push(Prisma.sql`p.status::text IN (${Prisma.join(query.status)})`);
  // APR-02.5: valores fixos do shared, escolhidos por um enum do schema.
  if (query.approval) {
    parts.push(
      Prisma.sql`p.approval_status::text IN (${Prisma.join([...APPROVAL_FILTER_STATUSES[query.approval]])})`,
    );
  }
  if (query.accountIds || query.platform) {
    const accounts = query.accountIds
      ? Prisma.sql`AND t.account_id IN (${Prisma.join(query.accountIds.map((id) => Prisma.sql`${id}::uuid`))})`
      : Prisma.empty;
    const platform = query.platform ? Prisma.sql`AND t.platform::text = ${query.platform}` : Prisma.empty;
    parts.push(
      Prisma.sql`EXISTS (SELECT 1 FROM post_targets t WHERE t.post_id = p.id ${accounts} ${platform})`,
    );
  }
  if (query.q) parts.push(Prisma.sql`p.search_text LIKE ${`%${escapeLike(normalizeSearch(query.q))}%`}`);
  // CAT-04.2: categoria (ou "Sem categoria"), qualquer uma das tags e origem.
  parts.push(...labelFilterSql(query));
  // COL-04.2: "Em colaboração" pelos destinos com colaboradores.
  if (query.collab) parts.push(postCollabFilterSql(query.collab, Prisma.sql`p`));
  return Prisma.join(parts, ' AND ');
}

/**
 * Passo 5: destinos que conflitam no intervalo com folga de 60 min nas pontas, sem os filtros (um
 * post escondido pelo filtro ainda conflita). Vizinhos da mesma conta a menos de 60 min marcam os
 * dois posts.
 */
async function conflictingPosts(tx: TenantTx, locationId: string, { start, end }: Range) {
  const targets = await tx.postTarget.findMany({
    where: {
      locationId,
      status: { notIn: NOT_CONFLICTING },
      runAt: { gte: new Date(start.getTime() - WINDOW_MS), lt: new Date(end.getTime() + WINDOW_MS) },
      post: { deletedAt: null, isSeriesTemplate: false },
    },
    orderBy: [{ accountId: 'asc' }, { runAt: 'asc' }],
    select: { postId: true, accountId: true, runAt: true },
  });
  const marked = new Set<string>();
  for (let i = 1; i < targets.length; i++) {
    const previous = targets[i - 1]!;
    const current = targets[i]!;
    if (
      previous.accountId === current.accountId &&
      // Um post tem no máximo um destino por conta (único `post_id, account_id`); fica como guarda.
      previous.postId !== current.postId &&
      current.runAt!.getTime() - previous.runAt!.getTime() < WINDOW_MS
    ) {
      marked.add(previous.postId);
      marked.add(current.postId);
    }
  }
  return marked;
}
