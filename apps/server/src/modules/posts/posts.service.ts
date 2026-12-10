import {
  type CreatePostInput,
  can,
  type ListPostsQueryInput,
  type Paginated,
  POST_OPTIONS_SCHEMAS,
  type PostDetail,
  type PostSummary,
  type PostTargetStatus,
  startOfDayInTimeZone,
  type TargetInputData,
  type UpdatePostInput,
} from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import { tenantContext } from '../../common/tenant/tenant-context';
import type { Prisma, SocialPlatform } from '../../generated/prisma/client';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { POST_DETAIL_INCLUDE, POST_SUMMARY_INCLUDE, toPostDetail, toPostSummary } from './post-view';
import {
  assetNotReady,
  duplicateTarget,
  forbidden,
  type LockedTarget,
  postAssetNotFound,
  postLocked,
  postNotDeletable,
  postNotFound,
  postVersionConflict,
  socialAccountNotFound,
  validationError,
} from './posts.errors';

/** Regra 1.6: o destino ainda não saiu para publicação. */
const EDITABLE: ReadonlySet<PostTargetStatus> = new Set(['DRAFT', 'SCHEDULED', 'ON_HOLD', 'FAILED']);
/** Regra 4: saiu para publicação; cancelar não chega mais nele. */
const IN_FLIGHT: ReadonlySet<PostTargetStatus> = new Set(['QUEUED', 'PUBLISHING', 'RETRYING']);
const CANCELABLE: PostTargetStatus[] = ['DRAFT', 'SCHEDULED', 'ON_HOLD'];
/** AGE-04.5: rascunho, cancelado ou encerrado. */
const DELETABLE: ReadonlySet<PostTargetStatus> = new Set(['DRAFT', 'PUBLISHED', 'FAILED', 'CANCELED']);

interface LockedRow {
  id: string;
  accountId: string;
  status: PostTargetStatus;
  format: string;
  captionOverride: string | null;
  options: Prisma.JsonValue;
}

interface ResolvedTarget extends TargetInputData {
  platform: SocialPlatform;
  /** Já no schema da plataforma da conta, com os padrões aplicados. */
  options: Record<string, unknown>;
}

/** Comparação de JSON sem depender da ordem das chaves (o jsonb reordena). */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const locked = (row: Pick<LockedRow, 'id' | 'accountId' | 'status'>): LockedTarget => ({
  targetId: row.id,
  accountId: row.accountId,
  status: row.status,
});

/**
 * Posts da sub-conta da URL (AGE-01, AGE-04, AGE-11). O RLS limita tudo a ela; o `locationId` nos
 * filtros é a segunda barreira. Agendar e publicar agora ficam no fluxo da Regra 2.
 */
@Injectable()
export class PostsService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
  ) {}

  /** AGE-01.1–01.4: o post nasce rascunho, sem passar pelas regras das redes. */
  async create(locationId: string, userId: string, input: CreatePostInput): Promise<PostDetail> {
    // A Regra 2 (agendar ao criar) chega com o fluxo de agendamento.
    if (input.schedule) throw validationError('Salve o rascunho e agende em seguida');
    assertNoDuplicateAccounts(input.targets);

    const postId = await this.prisma.tenantTransaction(async (tx) => {
      const targets = await this.resolveTargets(tx, locationId, input.targets);
      await this.assertAssetsReady(tx, locationId, input.mediaAssetIds);

      const post = await tx.post.create({
        data: { locationId, caption: input.caption, createdBy: userId },
      });
      await this.writeMedia(tx, locationId, post.id, input.mediaAssetIds);
      for (const target of targets) {
        await tx.postTarget.create({ data: targetData(locationId, post.id, target, 'DRAFT', null) });
      }
      await this.audit.record(
        {
          action: 'post.created',
          entity: 'post',
          entityId: post.id,
          data: { targets: targets.map(auditTarget), mediaCount: input.mediaAssetIds.length },
        },
        tx,
      );
      return post.id;
    });
    return this.get(locationId, postId);
  }

  /** Regra 1, passos 5 a 9 (AGE-04.1, AGE-04.2). */
  async update(
    locationId: string,
    postId: string,
    userId: string,
    input: UpdatePostInput,
  ): Promise<PostDetail> {
    if (input.targets) assertNoDuplicateAccounts(input.targets);

    await this.prisma.tenantTransaction(async (tx) => {
      const { post, targets } = await this.lockPost(tx, locationId, postId);
      if (post.version !== input.version) throw postVersionConflict();
      // EDITOR só mexe em rascunho (AGE-01.4, AGE-03.5).
      if (!targets.every((t) => t.status === 'DRAFT') && !canPublish()) throw forbidden();

      const blocked = new Map<string, LockedTarget>();
      const media = await tx.postMedia.findMany({
        where: { postId, locationId },
        orderBy: { position: 'asc' },
        select: { assetId: true },
      });
      const captionChanged = input.caption !== undefined && input.caption !== post.caption;
      const mediaChanged =
        input.mediaAssetIds !== undefined &&
        canonical(input.mediaAssetIds) !== canonical(media.map((m) => m.assetId));
      // Conteúdo-base vale para todos: todos os destinos vivos precisam aceitar mudança.
      if (captionChanged || mediaChanged) {
        for (const t of targets)
          if (t.status !== 'CANCELED' && !EDITABLE.has(t.status)) blocked.set(t.id, locked(t));
      }

      const added: ResolvedTarget[] = [];
      const changed: { row: LockedRow; next: ResolvedTarget }[] = [];
      const removed: LockedRow[] = [];
      if (input.targets) {
        const resolved = await this.resolveTargets(tx, locationId, input.targets);
        const current = new Map(targets.map((t) => [t.accountId, t]));
        for (const next of resolved) {
          const row = current.get(next.accountId);
          if (!row) {
            added.push(next);
          } else if (differs(row, next)) {
            if (EDITABLE.has(row.status)) changed.push({ row, next });
            else blocked.set(row.id, locked(row));
          }
        }
        const kept = new Set(resolved.map((t) => t.accountId));
        for (const row of targets) {
          if (kept.has(row.accountId) || row.status === 'CANCELED') continue;
          if (EDITABLE.has(row.status)) removed.push(row);
          else blocked.set(row.id, locked(row));
        }
      }
      if (blocked.size > 0) throw postLocked([...blocked.values()]);
      if (mediaChanged) await this.assertAssetsReady(tx, locationId, input.mediaAssetIds!);

      const nothingChanged =
        !captionChanged && !mediaChanged && added.length + changed.length + removed.length === 0;
      if (nothingChanged) return;

      const now = new Date();
      await tx.post.update({
        where: { id: postId },
        data: {
          ...(captionChanged && { caption: input.caption }),
          version: { increment: 1 },
          updatedBy: userId,
        },
      });
      if (mediaChanged) {
        await tx.postMedia.deleteMany({ where: { postId, locationId } });
        await this.writeMedia(tx, locationId, postId, input.mediaAssetIds!);
      }
      for (const { row, next } of changed) {
        await tx.postTarget.update({
          where: { id: row.id },
          data: {
            format: next.format,
            captionOverride: next.captionOverride,
            options: next.options as Prisma.InputJsonValue,
          },
        });
      }
      for (const row of removed) {
        if (row.status === 'DRAFT') await tx.postTarget.delete({ where: { id: row.id } });
        else
          await tx.postTarget.update({
            where: { id: row.id },
            data: { status: 'CANCELED', statusChangedAt: now },
          });
      }
      // Destino novo segue o post: rascunho continua rascunho; num post agendado entra no mesmo
      // horário (Regra 1.7). A revalidação desse destino vem com o fluxo de agendamento.
      const removedIds = new Set(removed.map((r) => r.id));
      const live = targets.filter((t) => t.status !== 'CANCELED' && !removedIds.has(t.id));
      const scheduledAt = live.some((t) => t.status !== 'DRAFT') ? post.scheduledAt : null;
      for (const next of added) {
        await tx.postTarget.create({
          data: targetData(locationId, postId, next, scheduledAt ? 'SCHEDULED' : 'DRAFT', scheduledAt),
        });
      }

      await this.audit.record(
        {
          action: 'post.updated',
          entity: 'post',
          entityId: postId,
          data: {
            version: post.version + 1,
            captionChanged,
            mediaChanged,
            added: added.map(auditTarget),
            changed: changed.map(({ row }) => row.id),
            removed: removed.map((row) => row.id),
          },
        },
        tx,
      );
    });
    return this.get(locationId, postId);
  }

  /** Regra 4 (AGE-04.2, AGE-04.4): ou cancela todos os que faltam sair, ou nenhum. */
  async cancel(locationId: string, postId: string): Promise<PostDetail> {
    await this.prisma.tenantTransaction(async (tx) => {
      const { targets } = await this.lockPost(tx, locationId, postId);
      const inFlight = targets.filter((t) => IN_FLIGHT.has(t.status));
      if (inFlight.length > 0) throw postLocked(inFlight.map(locked));

      const toCancel = targets.filter((t) => CANCELABLE.includes(t.status)).map((t) => t.id);
      if (toCancel.length > 0) {
        await tx.postTarget.updateMany({
          where: { id: { in: toCancel }, locationId, status: { in: CANCELABLE } },
          data: { status: 'CANCELED', statusChangedAt: new Date() },
        });
        await this.audit.record(
          { action: 'post.canceled', entity: 'post', entityId: postId, data: { targets: toCancel } },
          tx,
        );
      }
    });
    return this.get(locationId, postId);
  }

  /** Regra 4 (AGE-04.5): apagar é lógico e não tira o post da rede. */
  async remove(locationId: string, postId: string): Promise<void> {
    await this.prisma.tenantTransaction(async (tx) => {
      const { targets } = await this.lockPost(tx, locationId, postId);
      if (!targets.every((t) => t.status === 'DRAFT') && !canPublish()) throw forbidden();
      if (!targets.every((t) => DELETABLE.has(t.status))) throw postNotDeletable();
      await tx.post.update({ where: { id: postId }, data: { deletedAt: new Date() } });
      await this.audit.record(
        {
          action: 'post.deleted',
          entity: 'post',
          entityId: postId,
          data: { targets: targets.map((t) => ({ id: t.id, status: t.status })) },
        },
        tx,
      );
    });
  }

  /** AGE-11.1: o intervalo é de dias no fuso da sub-conta e filtra pelo horário do post. */
  async list(locationId: string, query: ListPostsQueryInput): Promise<Paginated<PostSummary>> {
    const { from, to, status, accountId, platform, page, pageSize } = query;
    let scheduledAt: Prisma.DateTimeNullableFilter | undefined;
    if (from || to) {
      const location = await this.prisma.db.location.findFirstOrThrow({
        where: { id: locationId },
        select: { timezone: true },
      });
      scheduledAt = {
        ...(from && { gte: startOfDayInTimeZone(from, location.timezone) }),
        ...(to && { lt: startOfDayInTimeZone(to, location.timezone, 1) }),
      };
    }
    const where: Prisma.PostWhereInput = {
      locationId,
      deletedAt: null,
      ...(scheduledAt && { scheduledAt }),
      ...(status && { status: { in: status } }),
      ...((accountId || platform) && {
        targets: { some: { ...(accountId && { accountId }), ...(platform && { platform }) } },
      }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.db.post.findMany({
        where,
        include: POST_SUMMARY_INCLUDE,
        orderBy: [{ scheduledAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.db.post.count({ where }),
    ]);
    return { items: rows.map(toPostSummary), page, pageSize, total };
  }

  /** AGE-11.2, AGE-11.3 */
  async get(locationId: string, postId: string): Promise<PostDetail> {
    const post = await this.prisma.db.post.findFirst({
      where: { id: postId, locationId, deletedAt: null },
      include: POST_DETAIL_INCLUDE,
    });
    if (!post) throw postNotFound();
    return toPostDetail(post);
  }

  /**
   * Trava o post e depois os destinos (a ordem do gatilho de agregação), e os relê. A reserva do
   * dispatcher espera esta trava e reavalia o horário (Regra 5.2).
   */
  private async lockPost(tx: TenantTx, locationId: string, postId: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM posts
      WHERE id = ${postId}::uuid AND location_id = ${locationId}::uuid AND deleted_at IS NULL
      FOR UPDATE`;
    if (rows.length === 0) throw postNotFound();
    await tx.$queryRaw`SELECT id FROM post_targets WHERE post_id = ${postId}::uuid FOR UPDATE`;
    const post = await tx.post.findFirstOrThrow({ where: { id: postId, locationId } });
    const targets: LockedRow[] = await tx.postTarget.findMany({
      where: { postId, locationId },
      select: { id: true, accountId: true, status: true, format: true, captionOverride: true, options: true },
    });
    return { post, targets };
  }

  /** Regra 1, passos 1 e 3: contas da sub-conta e opções da rede de cada uma. */
  private async resolveTargets(
    tx: TenantTx,
    locationId: string,
    inputs: TargetInputData[],
  ): Promise<ResolvedTarget[]> {
    const accounts = await tx.socialAccount.findMany({
      where: { id: { in: inputs.map((t) => t.accountId) }, locationId },
      select: { id: true, platform: true },
    });
    const platformOf = new Map(accounts.map((a) => [a.id, a.platform]));
    const resolved: ResolvedTarget[] = [];
    for (const [index, input] of inputs.entries()) {
      const platform = platformOf.get(input.accountId);
      if (!platform) throw socialAccountNotFound();
      const options = POST_OPTIONS_SCHEMAS[platform].safeParse(input.options);
      if (!options.success) {
        throw validationError('As opções não são desta rede', {
          issues: [{ path: `targets.${index}.options`, message: 'Opções de outra rede' }],
        });
      }
      resolved.push({ ...input, platform, options: options.data as Record<string, unknown> });
    }
    return resolved;
  }

  /** Regra 1, passo 2 (AGE-01.3). */
  private async assertAssetsReady(tx: TenantTx, locationId: string, assetIds: string[]): Promise<void> {
    if (assetIds.length === 0) return;
    if (new Set(assetIds).size !== assetIds.length)
      throw validationError('A mesma mídia aparece mais de uma vez');
    const assets = await tx.asset.findMany({
      where: { id: { in: assetIds }, locationId },
      select: { status: true },
    });
    if (assets.length !== assetIds.length) throw postAssetNotFound();
    if (assets.some((a) => a.status !== 'READY')) throw assetNotReady();
  }

  private async writeMedia(tx: TenantTx, locationId: string, postId: string, assetIds: string[]) {
    if (assetIds.length === 0) return;
    await tx.postMedia.createMany({
      data: assetIds.map((assetId, position) => ({ postId, locationId, assetId, position })),
    });
  }
}

/** AGE-01.2: antes de ir ao banco. */
function assertNoDuplicateAccounts(targets: TargetInputData[]): void {
  if (new Set(targets.map((t) => t.accountId)).size !== targets.length) throw duplicateTarget();
}

/** POSTS_PUBLISH no papel efetivo da sub-conta (o guard da rota só exigiu POSTS_EDIT). */
function canPublish(): boolean {
  const { agencyRole, locationRole } = tenantContext.get();
  return !!agencyRole && can({ agencyRole, locationRole }, 'POSTS_PUBLISH');
}

function differs(row: LockedRow, next: ResolvedTarget): boolean {
  return (
    row.format !== next.format ||
    row.captionOverride !== next.captionOverride ||
    canonical(row.options) !== canonical(next.options)
  );
}

function targetData(
  locationId: string,
  postId: string,
  target: ResolvedTarget,
  status: 'DRAFT' | 'SCHEDULED',
  runAt: Date | null,
): Prisma.PostTargetUncheckedCreateInput {
  return {
    postId,
    locationId,
    accountId: target.accountId,
    platform: target.platform,
    format: target.format,
    captionOverride: target.captionOverride,
    options: target.options as Prisma.InputJsonValue,
    status,
    runAt,
  };
}

/** Auditoria sem legenda nem opções (AGE-12.1). */
const auditTarget = (target: ResolvedTarget) => ({
  accountId: target.accountId,
  platform: target.platform,
  format: target.format,
});
