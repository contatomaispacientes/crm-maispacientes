import {
  type ApprovalDecisionInput,
  type ApprovalInspectResponse,
  type ApprovalLinkCreateInput,
  type ApprovalLinkCreateResponse,
  type ApprovalLinkList,
  type ApprovalLinkListQueryInput,
  type ApprovalLinkSummary,
  type ApprovalMode,
  type ApprovalPostView,
  approvalIncludesClient,
  collaboratorsOf,
  startOfDayInTimeZone,
} from '@crmsociais/shared';
import { Inject, Injectable } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';
import { runInTenant, tenantContext } from '../../common/tenant/tenant-context';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { Prisma } from '../../generated/prisma/client';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { postNotFound } from '../posts/posts.errors';
import {
  approvalLinkTokenHint,
  buildApprovalLinkToken,
  hashApprovalLinkSecret,
  parseApprovalLinkToken,
} from './approval-link-token';
import { ApprovalService } from './approval.service';
import { approvalDisabled, approvalLinkInvalid, approvalLinkNotFound } from './approvals.errors';

const DAY_MS = 86_400_000;
/** Redes com primeiro comentário (spec 03). */
const FIRST_COMMENT_PLATFORMS = new Set(['INSTAGRAM', 'FACEBOOK']);

const LINK_SELECT = {
  id: true,
  clientName: true,
  fromDate: true,
  toDate: true,
  tokenHint: true,
  expiresAt: true,
  revokedAt: true,
  lastViewedAt: true,
  createdAt: true,
  creator: { select: { name: true } },
} satisfies Prisma.ApprovalLinkSelect;

type LinkRow = Prisma.ApprovalLinkGetPayload<{ select: typeof LINK_SELECT }>;
type Counts = ApprovalLinkSummary['counts'];

const day = (value: Date) => value.toISOString().slice(0, 10);
const EMPTY_COUNTS: Counts = { approved: 0, pending: 0, changesRequested: 0 };

function toSummary(row: LinkRow, counts: Counts, now: Date): ApprovalLinkSummary {
  return {
    id: row.id,
    clientName: row.clientName,
    fromDate: day(row.fromDate),
    toDate: day(row.toDate),
    tokenHint: row.tokenHint,
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
    status: row.revokedAt ? 'REVOKED' : row.expiresAt <= now ? 'EXPIRED' : 'ACTIVE',
    lastViewedAt: row.lastViewedAt?.toISOString() ?? null,
    createdBy: { name: row.creator.name },
    createdAt: row.createdAt.toISOString(),
    counts,
  };
}

/** Link aberto pelo token, válido no momento da leitura (seção 3.5). */
interface OpenLink {
  id: string;
  locationId: string;
  agencyName: string;
  locationName: string;
  timezone: string;
  clientName: string | null;
  fromDate: string;
  toDate: string;
}

/**
 * Posts que o cliente vê (APR-03.4): do período pelo `coalesce(scheduled_at, planned_at)` no fuso
 * da sub-conta, não apagados, não modelo de série, em `PENDING_CLIENT`, `APPROVED` ou com ajuste
 * pedido **pelo cliente** (o último evento que levou a `CHANGES_REQUESTED` é do link).
 */
function visiblePostsSql(locationId: string, from: string, to: string, timezone: string, postId?: string) {
  const start = startOfDayInTimeZone(from, timezone).toISOString();
  const end = startOfDayInTimeZone(to, timezone, 1).toISOString();
  const only = postId ? Prisma.sql`AND p.id = ${postId}::uuid` : Prisma.empty;
  return Prisma.sql`
    SELECT p.id FROM posts p
    WHERE p.location_id = ${locationId}::uuid AND p.deleted_at IS NULL AND NOT p.is_series_template
      AND coalesce(p.scheduled_at, p.planned_at) >= ${start}::timestamptz
      AND coalesce(p.scheduled_at, p.planned_at) < ${end}::timestamptz
      ${only}
      AND (p.approval_status IN ('PENDING_CLIENT', 'APPROVED')
        OR (p.approval_status = 'CHANGES_REQUESTED' AND (
          SELECT e.action FROM post_approval_events e
          WHERE e.post_id = p.id AND e.to_status = 'CHANGES_REQUESTED'
          ORDER BY e.created_at DESC, e.id DESC LIMIT 1) = 'CLIENT_REQUEST_CHANGES'))
    ORDER BY coalesce(p.scheduled_at, p.planned_at), p.id`;
}

/** Link de aprovação do cliente (spec 08, seção 3.5): a parte da equipe e a página pública. */
@Injectable()
export class ApprovalLinksService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** APR-03.1, APR-03.2: a URL completa só existe nesta resposta; no banco, o hash e o fim do token. */
  async create(
    locationId: string,
    userId: string,
    input: ApprovalLinkCreateInput,
    now = new Date(),
  ): Promise<ApprovalLinkCreateResponse> {
    const { token, secretHash } = buildApprovalLinkToken(tenantContext.get().agencyId!, locationId);
    const { link, mode } = await this.prisma.tenantTransaction(async (tx) => {
      const mode = await this.modeOf(tx, locationId);
      if (!approvalIncludesClient(mode)) throw approvalDisabled();
      const link = await tx.approvalLink.create({
        data: {
          locationId,
          tokenHash: secretHash,
          tokenHint: approvalLinkTokenHint(token),
          clientName: input.clientName,
          fromDate: new Date(`${input.fromDate}T00:00:00Z`),
          toDate: new Date(`${input.toDate}T00:00:00Z`),
          expiresAt: new Date(now.getTime() + input.expiresInDays * DAY_MS),
          createdBy: userId,
        },
        select: { id: true },
      });
      await this.audit.record(
        {
          action: 'approval_link.created',
          entity: 'approval_link',
          entityId: link.id,
          data: {
            fromDate: input.fromDate,
            toDate: input.toDate,
            expiresInDays: input.expiresInDays,
            includePosts: input.includePosts,
          },
        },
        tx,
      );
      return { link, mode };
    });
    // APR-03.1: no modo `CLIENT`, leva os posts do período em `NONE`/`CHANGES_REQUESTED` ao cliente,
    // pelo mesmo service da ação "Enviar ao cliente" (uma transação por post).
    if (input.includePosts && mode === 'CLIENT') {
      await this.sendPeriodToClient(locationId, userId, input.fromDate, input.toDate);
    }
    const [summary] = await this.summaries(locationId, { id: link.id }, now);
    // O fragmento não vai ao servidor nem ao `Referer` (APR-03.9).
    return { link: summary!, url: `${this.env.APP_URL}/aprovar#${token}` };
  }

  /** APR-03.8: mais recentes primeiro, com as contagens do período. */
  async list(
    locationId: string,
    { page, pageSize }: ApprovalLinkListQueryInput,
    now = new Date(),
  ): Promise<ApprovalLinkList> {
    const [items, total] = await Promise.all([
      this.summaries(locationId, {}, now, { skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.db.approvalLink.count({ where: { locationId } }),
    ]);
    return { items, page, pageSize, total };
  }

  /** APR-03.8: vale na hora. Idempotente: o segundo pedido não muda nada nem audita de novo. */
  async revoke(
    locationId: string,
    userId: string,
    linkId: string,
    now = new Date(),
  ): Promise<ApprovalLinkSummary> {
    await this.prisma.tenantTransaction(async (tx) => {
      const claimed = await tx.approvalLink.updateMany({
        where: { id: linkId, locationId, revokedAt: null },
        data: { revokedAt: now, revokedBy: userId },
      });
      const exists = await tx.approvalLink.count({ where: { id: linkId, locationId } });
      if (exists === 0) throw approvalLinkNotFound();
      if (claimed.count === 1) {
        await this.audit.record(
          { action: 'approval_link.revoked', entity: 'approval_link', entityId: linkId },
          tx,
        );
      }
    });
    const [summary] = await this.summaries(locationId, { id: linkId }, now);
    return summary!;
  }

  /** APR-03.4: a página do cliente. Grava a última visita. */
  inspect(token: string, now = new Date()): Promise<ApprovalInspectResponse> {
    return this.withLink(token, now, async (link) => {
      await this.prisma.db.approvalLink.update({
        where: { id: link.id },
        data: { lastViewedAt: now },
        select: { id: true },
      });
      const posts = await this.views(link);
      const count = (status: ApprovalPostView['status']) => posts.filter((p) => p.status === status).length;
      return {
        agencyName: link.agencyName,
        locationName: link.locationName,
        timezone: link.timezone,
        fromDate: link.fromDate,
        toDate: link.toDate,
        clientName: link.clientName,
        posts,
        counts: {
          total: posts.length,
          approved: count('APPROVED'),
          pending: count('PENDING_CLIENT'),
          changesRequested: count('CHANGES_REQUESTED'),
        },
      };
    });
  }

  /**
   * APR-03.5, APR-03.6: decisão do cliente sobre um post do período do link (fora dele, ou de outra
   * sub-conta, `POST_NOT_FOUND`). A versão vista vai ao `ApprovalService`, que recusa com
   * `POST_VERSION_CONFLICT` se o post mudou.
   */
  decide(input: ApprovalDecisionInput, now = new Date()): Promise<ApprovalPostView> {
    return this.withLink(input.token, now, async (link) => {
      const [visible] = await this.views(link, input.postId);
      if (!visible) throw postNotFound();
      await this.approvals.act(
        link.locationId,
        input.postId,
        {
          action: input.decision === 'APPROVE' ? 'CLIENT_APPROVE' : 'CLIENT_REQUEST_CHANGES',
          comment: input.comment,
          version: input.version,
        },
        { kind: 'CLIENT', linkId: link.id },
      );
      const [updated] = await this.views(link, input.postId);
      if (!updated) throw postNotFound();
      return updated;
    });
  }

  private async modeOf(tx: TenantTx, locationId: string): Promise<ApprovalMode> {
    const { approvalMode } = await tx.location.findFirstOrThrow({
      where: { id: locationId },
      select: { approvalMode: true },
    });
    return approvalMode;
  }

  private async sendPeriodToClient(locationId: string, userId: string, from: string, to: string) {
    const { timezone } = await this.prisma.db.location.findFirstOrThrow({
      where: { id: locationId },
      select: { timezone: true },
    });
    const start = startOfDayInTimeZone(from, timezone).toISOString();
    const end = startOfDayInTimeZone(to, timezone, 1).toISOString();
    const posts = await this.prisma.tenantTransaction(
      (tx) =>
        tx.$queryRaw<{ id: string; version: number }[]>`
        SELECT p.id, p.version FROM posts p
        WHERE p.location_id = ${locationId}::uuid AND p.deleted_at IS NULL AND NOT p.is_series_template
          AND p.approval_status IN ('NONE', 'CHANGES_REQUESTED')
          -- Só o que ainda vai sair: post publicado, em envio ou cancelado não pede aprovação.
          AND p.status IN ('DRAFT', 'SCHEDULED', 'ON_HOLD', 'FAILED')
          AND coalesce(p.scheduled_at, p.planned_at) >= ${start}::timestamptz
          AND coalesce(p.scheduled_at, p.planned_at) < ${end}::timestamptz
        ORDER BY coalesce(p.scheduled_at, p.planned_at), p.id`,
    );
    for (const post of posts) {
      try {
        await this.approvals.act(
          locationId,
          post.id,
          { action: 'SEND_TO_CLIENT', version: post.version },
          { kind: 'USER', userId },
        );
      } catch (error) {
        // Post editado, apagado ou já movido entre a leitura e a ação: fica como está.
        if (!(error instanceof DomainException)) throw error;
      }
    }
  }

  /** Links com as contagens dos posts do período visíveis ao cliente, numa consulta agrupada. */
  private async summaries(
    locationId: string,
    where: Prisma.ApprovalLinkWhereInput,
    now: Date,
    page?: { skip: number; take: number },
  ): Promise<ApprovalLinkSummary[]> {
    return this.prisma.tenantTransaction(async (tx) => {
      const rows = await tx.approvalLink.findMany({
        where: { ...where, locationId },
        select: LINK_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...page,
      });
      if (rows.length === 0) return [];
      const { timezone } = await tx.location.findFirstOrThrow({
        where: { id: locationId },
        select: { timezone: true },
      });
      const counts = await tx.$queryRaw<{ id: string; approved: number; pending: number; changes: number }[]>`
        SELECT l.id,
          count(p.id) FILTER (WHERE p.approval_status = 'APPROVED')::int AS approved,
          count(p.id) FILTER (WHERE p.approval_status = 'PENDING_CLIENT')::int AS pending,
          count(p.id) FILTER (WHERE p.approval_status = 'CHANGES_REQUESTED'
            AND e.action = 'CLIENT_REQUEST_CHANGES')::int AS changes
        FROM approval_links l
        LEFT JOIN posts p ON p.location_id = l.location_id AND p.deleted_at IS NULL
          AND NOT p.is_series_template
          AND coalesce(p.scheduled_at, p.planned_at) >= (l.from_date::timestamp AT TIME ZONE ${timezone})
          AND coalesce(p.scheduled_at, p.planned_at) < ((l.to_date + 1)::timestamp AT TIME ZONE ${timezone})
        LEFT JOIN LATERAL (
          SELECT ev.action FROM post_approval_events ev
          WHERE ev.post_id = p.id AND ev.to_status = 'CHANGES_REQUESTED'
          ORDER BY ev.created_at DESC, ev.id DESC LIMIT 1
        ) e ON p.approval_status = 'CHANGES_REQUESTED'
        WHERE l.location_id = ${locationId}::uuid
          AND l.id IN (${Prisma.join(rows.map((row) => Prisma.sql`${row.id}::uuid`))})
        GROUP BY l.id`;
      const byId = new Map(
        counts.map((c) => [c.id, { approved: c.approved, pending: c.pending, changesRequested: c.changes }]),
      );
      return rows.map((row) => toSummary(row, byId.get(row.id) ?? EMPTY_COUNTS, now));
    });
  }

  /** A prévia dos posts visíveis (APR-03.4), só com o que o cliente pode ver (APR-03.9). */
  private views(link: OpenLink, postId?: string): Promise<ApprovalPostView[]> {
    return this.prisma.tenantTransaction(async (tx) => {
      const ids = (
        await tx.$queryRaw<{ id: string }[]>(
          visiblePostsSql(link.locationId, link.fromDate, link.toDate, link.timezone, postId),
        )
      ).map((row) => row.id);
      if (ids.length === 0) return [];
      const [posts, events] = await Promise.all([
        tx.post.findMany({
          where: { id: { in: ids }, locationId: link.locationId },
          select: {
            id: true,
            version: true,
            caption: true,
            firstComment: true,
            scheduledAt: true,
            plannedAt: true,
            approvalStatus: true,
            media: {
              orderBy: { position: 'asc' },
              select: { asset: { select: { kind: true, storageKey: true, width: true, height: true } } },
            },
            targets: {
              where: { status: { not: 'CANCELED' } },
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
              select: {
                platform: true,
                format: true,
                captionOverride: true,
                firstCommentOverride: true,
                options: true,
                account: { select: { name: true, avatarKey: true } },
              },
            },
          },
        }),
        tx.postApprovalEvent.findMany({
          where: { postId: { in: ids }, locationId: link.locationId, action: 'CLIENT_REQUEST_CHANGES' },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { postId: true, comment: true },
        }),
      ]);
      const lastComment = new Map<string, string | null>();
      for (const event of events)
        if (!lastComment.has(event.postId)) lastComment.set(event.postId, event.comment);
      const base = this.env.MEDIA_PUBLIC_URL.replace(/\/+$/, '');
      const byId = new Map(posts.map((post) => [post.id, post]));
      return ids.flatMap((id): ApprovalPostView[] => {
        const post = byId.get(id);
        const at = post && (post.scheduledAt ?? post.plannedAt);
        if (!post || !at) return [];
        return [
          {
            id: post.id,
            version: post.version,
            at: at.toISOString(),
            status: post.approvalStatus as ApprovalPostView['status'],
            targets: post.targets.map((target) => ({
              platform: target.platform,
              accountName: target.account.name,
              accountAvatarUrl: target.account.avatarKey ? `${base}/${target.account.avatarKey}` : null,
              format: target.format,
              caption: target.captionOverride ?? post.caption,
              firstComment: FIRST_COMMENT_PLATFORMS.has(target.platform)
                ? (target.firstCommentOverride ?? post.firstComment)
                : null,
              collaborators: collaboratorsOf(target.options),
            })),
            media: post.media.flatMap(({ asset }) =>
              asset.kind === 'IMAGE' || asset.kind === 'VIDEO'
                ? [
                    {
                      url: `${base}/${asset.storageKey}`,
                      kind: asset.kind,
                      width: asset.width,
                      height: asset.height,
                    },
                  ]
                : [],
            ),
            lastClientComment: lastComment.get(post.id) ?? null,
          },
        ];
      });
    });
  }

  /**
   * Abre o contexto com a agência e a sub-conta do próprio token e procura o hash sob o RLS: ids
   * trocados não acham nada (APR-06.2). Inexistente, vencido, revogado ou sub-conta arquivada dão o
   * mesmo `APPROVAL_LINK_INVALID` (APR-03.7). Nenhum usuário entra no contexto.
   */
  private async withLink<T>(token: string, now: Date, fn: (link: OpenLink) => Promise<T>): Promise<T> {
    const parts = parseApprovalLinkToken(token);
    if (!parts) throw approvalLinkInvalid();
    const { ip } = tenantContext.get();
    return runInTenant({ agencyId: parts.agencyId, locationId: parts.locationId }, async () => {
      if (ip) tenantContext.set({ ip });
      const db = this.prisma.db;
      const [link, location] = await Promise.all([
        db.approvalLink.findFirst({
          where: { tokenHash: hashApprovalLinkSecret(parts.secret), locationId: parts.locationId },
          select: {
            id: true,
            clientName: true,
            fromDate: true,
            toDate: true,
            expiresAt: true,
            revokedAt: true,
          },
        }),
        db.location.findFirst({
          where: { id: parts.locationId, agencyId: parts.agencyId, status: 'ACTIVE' },
          select: { name: true, timezone: true, agency: { select: { name: true } } },
        }),
      ]);
      if (!link || !location || link.revokedAt || link.expiresAt <= now) throw approvalLinkInvalid();
      return fn({
        id: link.id,
        locationId: parts.locationId,
        agencyName: location.agency.name,
        locationName: location.name,
        timezone: location.timezone,
        clientName: link.clientName,
        fromDate: day(link.fromDate),
        toDate: day(link.toDate),
      });
    });
  }
}
