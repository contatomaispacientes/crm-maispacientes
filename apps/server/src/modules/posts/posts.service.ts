import {
  APPROVAL_FILTER_STATUSES,
  BULK_MAX_POSTS,
  COLLAB_MESSAGES,
  collaboratorIssues,
  type CreatePostInput,
  can,
  commentPermissionIssue,
  dailyLimitIssue,
  effectiveComment,
  hasCommentScopes,
  type ListPostsQueryInput,
  type MediaForValidation,
  normalizeSearch,
  type Paginated,
  POST_OPTIONS_SCHEMAS,
  POST_RULES,
  type PostDetail,
  REPEAT_RULE_MESSAGES,
  type RepeatRuleInput,
  repeatRuleProblem,
  type PostIdsResponse,
  type PostSummary,
  type PostTargetStatus,
  type ResolveOverdueInput,
  type ScheduleInputData,
  type ShiftUnit,
  shiftInstant,
  startOfDayInTimeZone,
  type TargetInputData,
  type UpdatePostInput,
  validateComment,
  validateTarget,
} from '@crmsociais/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { tenantContext } from '../../common/tenant/tenant-context';
import { Prisma, type SocialPlatform } from '../../generated/prisma/client';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { releaseImportedCovers } from '../history/history-store';
import { DispatchService, type PreparedToDiscard } from './dispatch.service';
import { PostDispatcher } from './post-dispatcher';
import { escapeLike } from '../../common/db/escape-like';
import { postCollabFilterSql } from '../../common/db/collab';
import { POST_DETAIL_INCLUDE, POST_SUMMARY_INCLUDE, toPostDetail, toPostSummary } from './post-view';
import {
  accountNotActive,
  assetNotReady,
  duplicateTarget,
  forbidden,
  type LockedTarget,
  notOverdue,
  notRetryable,
  postAssetNotFound,
  postLocked,
  assertNotNative,
  postNotDeletable,
  postNotFound,
  postAlreadyInSeries,
  postNotScheduled,
  postValidationFailed,
  postVersionConflict,
  scheduleInPast,
  scheduleTooFar,
  socialAccountNotFound,
  type TargetIssues,
  validationError,
} from './posts.errors';
import { createSeries } from './series-store';
import { applyApprovalStep, approvalModeOf } from '../approvals/approval-store';
import {
  assertCategoryUsable,
  assertLabelFilterExists,
  assertTagsExist,
  labelFilterWhere,
  resolveTagNames,
} from '../labels/label-store';

/** Regra 1.6: o destino ainda não saiu para publicação. */
const EDITABLE: ReadonlySet<PostTargetStatus> = new Set(['DRAFT', 'SCHEDULED', 'ON_HOLD', 'FAILED']);
/** Regra 4: saiu para publicação; cancelar não chega mais nele. */
const IN_FLIGHT: ReadonlySet<PostTargetStatus> = new Set(['QUEUED', 'PUBLISHING', 'RETRYING']);
const CANCELABLE: PostTargetStatus[] = ['DRAFT', 'SCHEDULED', 'ON_HOLD'];
/** AGE-04.5: rascunho, cancelado ou encerrado. */
const DELETABLE: ReadonlySet<PostTargetStatus> = new Set(['DRAFT', 'PUBLISHED', 'FAILED', 'CANCELED']);
/** Regra 2.1: o que agendar ou publicar agora alcança. */
const SCHEDULABLE: PostTargetStatus[] = ['DRAFT', 'SCHEDULED', 'ON_HOLD'];
/** Regra 3: o que já conta no limite diário da conta. */
const COUNTS_FOR_DAILY_LIMIT: PostTargetStatus[] = [
  'SCHEDULED',
  'QUEUED',
  'PUBLISHING',
  'RETRYING',
  'PUBLISHED',
];

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** Regra 2.2: folga para o relógio do navegador. */
const CLOCK_SKEW_MS = MINUTE_MS;
const MAX_AHEAD_MS = 365 * DAY_MS;
/** Regra 2.6: o que vence em até 10 min vai direto ao dispatcher. */
const KICK_WINDOW_MS = 10 * MINUTE_MS;

interface LockedRow {
  id: string;
  accountId: string;
  platform: SocialPlatform;
  status: PostTargetStatus;
  holdReason: string | null;
  format: string;
  captionOverride: string | null;
  firstCommentOverride: string | null;
  options: Prisma.JsonValue;
  runAt: Date | null;
}

/**
 * Quem materializa as ocorrências de uma série nova depois do commit (o `SeriesService`, que se
 * registra aqui; sem ele, a varredura do scheduler materializa).
 */
export interface SeriesMaterializer {
  materialize(locationId: string, seriesId: string): Promise<unknown>;
}

/** Auditoria de quem chama: `false` quando ele registra a própria ação; `bulkId` na ação em massa. */
type AuditOption = false | { bulkId?: string };

/** Conteúdo-base do post que a validação lê (legenda e primeiro comentário). */
interface PostBase {
  caption: string;
  firstComment: string | null;
}

/** Destino como a validação o enxerga (Regra 3). */
interface CheckedTarget {
  id: string;
  accountId: string;
  platform: SocialPlatform;
  format: string;
  captionOverride: string | null;
  firstCommentOverride: string | null;
  options: unknown;
  runAt: Date | null;
}

interface Scheduled {
  at: Date;
  targetIds: string[];
  /** Preparado de antes do novo horário, a descartar depois do commit (Regra 2.5). */
  discards: PreparedToDiscard[];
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
 * Posts da sub-conta da URL (AGE-01, AGE-03, AGE-04, AGE-11). O RLS limita tudo a ela; o
 * `locationId` nos filtros é a segunda barreira.
 */
@Injectable()
export class PostsService {
  private readonly logger = new Logger(PostsService.name);
  private seriesMaterializer: SeriesMaterializer | undefined;

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
    private readonly dispatcher: PostDispatcher,
    private readonly dispatch: DispatchService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** O `SeriesService` se registra ao nascer (ele depende deste service, não o contrário). */
  useSeriesMaterializer(materializer: SeriesMaterializer): void {
    this.seriesMaterializer = materializer;
  }

  /**
   * AGE-01.1–01.4: o post nasce rascunho, sem passar pelas regras das redes. Com `schedule`, a Regra 2
   * roda na mesma transação: se não der para agendar, o post não é criado.
   */
  async create(
    locationId: string,
    userId: string,
    input: CreatePostInput,
    /**
     * `tagNames`: tags por nome, criadas se faltarem, na mesma transação (conector MCP, spec 14): a
     * tag só fica se o post passar na conferência.
     */
    options: { tagNames?: readonly string[] } = {},
  ): Promise<PostDetail> {
    if (input.schedule && !canPublish()) throw forbidden();
    assertNoDuplicateAccounts(input.targets);

    const now = new Date();
    const { postId, scheduled, seriesId } = await this.prisma.tenantTransaction(async (tx) => {
      const targets = await this.resolveTargets(tx, locationId, input.targets);
      await this.assertAssetsReady(tx, locationId, input.mediaAssetIds);
      // CAT-03.1: o post novo nasce marcado (categoria ativa e tags da sub-conta).
      const categoryId = input.categoryId ?? null;
      let tagIds = input.tagIds ?? [];
      if (categoryId) await assertCategoryUsable(tx, locationId, categoryId);
      await assertTagsExist(tx, locationId, tagIds);
      if (options.tagNames && options.tagNames.length > 0) {
        const { tags, created } = await resolveTagNames(tx, locationId, options.tagNames);
        tagIds = [...new Set([...tagIds, ...tags.map((tag) => tag.id)])];
        for (const tag of created) {
          await this.audit.record({ action: 'tag.created', entity: 'tag', entityId: tag.id }, tx);
        }
      }

      const post = await tx.post.create({
        data: {
          locationId,
          caption: input.caption,
          firstComment: input.firstComment,
          plannedAt: input.plannedAt ? new Date(input.plannedAt) : null,
          searchText: searchTextOf(input.caption, targets),
          createdBy: userId,
          categoryId,
        },
      });
      if (tagIds.length > 0) {
        await tx.postTagLink.createMany({
          data: tagIds.map((tagId) => ({ postId: post.id, locationId, tagId })),
        });
      }
      await this.writeMedia(tx, locationId, post.id, input.mediaAssetIds);
      const rows: LockedRow[] = [];
      for (const target of targets) {
        rows.push(
          await tx.postTarget.create({
            data: targetData(locationId, post.id, target, 'DRAFT', null),
            select: LOCKED_SELECT,
          }),
        );
      }
      await this.audit.record(
        {
          action: 'post.created',
          entity: 'post',
          entityId: post.id,
          data: {
            targets: targets.map(auditTarget),
            mediaCount: input.mediaAssetIds.length,
            ...(categoryId && { categoryId }),
            ...(tagIds.length > 0 && { tagIds }),
          },
        },
        tx,
      );
      const scheduled = input.schedule
        ? await this.scheduleLocked(tx, locationId, post, rows, input.schedule, now, {}, null)
        : null;
      // LOP-02.1: `repeat` cria a série na mesma transação do agendamento.
      const seriesId =
        scheduled && input.schedule?.repeat
          ? await this.startSeries(tx, locationId, post.id, scheduled.at, input.schedule.repeat, userId)
          : null;
      if (scheduled) await this.autoApprove(tx, locationId, post.id, userId);
      return { postId: post.id, scheduled, seriesId };
    });
    await this.kickIfSoon(locationId, scheduled, now);
    await this.materializeNewSeries(locationId, seriesId);
    return this.get(locationId, postId);
  }

  /**
   * Regra 2 (AGE-03.1–03.4): agenda ou publica agora os destinos que ainda não saíram. Com `repeat`,
   * cria a série (LOP-02.1, LOP-02.5).
   */
  async schedule(locationId: string, postId: string, input: ScheduleInputData): Promise<PostDetail> {
    await this.applySchedule(locationId, postId, input);
    return this.get(locationId, postId);
  }

  /** O mesmo que `schedule`, sem devolver o post: a materialização da série reutiliza (LOP-02.4). */
  async applySchedule(locationId: string, postId: string, input: ScheduleInputData): Promise<void> {
    const now = new Date();
    const { scheduled, seriesId } = await this.prisma.tenantTransaction(async (tx) => {
      const { post, targets } = await this.lockPost(tx, locationId, postId);
      if (input.repeat && post.seriesId) throw postAlreadyInSeries();
      // APR-02.3 × APR-04.2: agendar um rascunho aprova; reagendar (arrastar, mover) não muda nada.
      const fromDraft = targets.every((t) => t.status === 'DRAFT' || t.status === 'CANCELED');
      const scheduled = await this.scheduleLocked(tx, locationId, post, targets, input, now);
      let seriesId: string | null = null;
      const { userId } = tenantContext.get();
      if (input.repeat) {
        if (!userId) throw new Error('série sem usuário no contexto');
        seriesId = await this.startSeries(tx, locationId, post.id, scheduled.at, input.repeat, userId);
      }
      if (userId && canPublish() && fromDraft) await this.autoApprove(tx, locationId, post.id, userId);
      return { scheduled, seriesId };
    });
    await this.dispatch.discard(scheduled.discards);
    await this.kickIfSoon(locationId, scheduled, now);
    await this.materializeNewSeries(locationId, seriesId);
  }

  /**
   * Agenda dentro da transação de quem chama (a materialização da série cria e agenda a ocorrência
   * juntas, LOP-02.4). Sem `repeat`. Devolve o que roda depois do commit (descarte e kick).
   */
  async scheduleWithin(
    tx: TenantTx,
    locationId: string,
    postId: string,
    at: Date,
  ): Promise<() => Promise<void>> {
    const now = new Date();
    const { post, targets } = await this.lockPost(tx, locationId, postId);
    // Agendamento do sistema (série, fila), mesmo dentro de uma requisição: não marca `updated_by`.
    const scheduled = await this.scheduleLocked(
      tx,
      locationId,
      post,
      targets,
      { at: at.toISOString() },
      now,
      {},
      null,
    );
    return async () => {
      await this.dispatch.discard(scheduled.discards);
      await this.kickIfSoon(locationId, scheduled, now);
    };
  }

  /** LOP-02.5 no service: a regra contra o primeiro horário, no fuso da sub-conta. */
  private async startSeries(
    tx: TenantTx,
    locationId: string,
    postId: string,
    at: Date,
    rule: RepeatRuleInput,
    userId: string,
  ): Promise<string> {
    const { timezone } = await tx.location.findFirstOrThrow({
      where: { id: locationId },
      select: { timezone: true },
    });
    const problem = repeatRuleProblem(rule, at, timezone);
    if (problem) {
      const message = REPEAT_RULE_MESSAGES[problem];
      const path = problem === 'WEEKDAY_NOT_INCLUDED' ? 'repeat.weekdays' : 'repeat.until';
      throw validationError(message, { issues: [{ path, message }] });
    }
    const seriesId = await createSeries(tx, { locationId, postId, at, rule, timeZone: timezone, userId });
    await this.audit.record(
      {
        action: 'post.updated',
        entity: 'post',
        entityId: postId,
        data: { series: 'created', seriesId, weekdays: rule.weekdays, until: rule.until },
      },
      tx,
    );
    return seriesId;
  }

  /**
   * Depois do commit (seção 3.4): as ocorrências das próximas 8 semanas. Falhar aqui não desfaz o
   * agendamento: a varredura do scheduler completa.
   */
  private async materializeNewSeries(locationId: string, seriesId: string | null): Promise<void> {
    if (!seriesId || !this.seriesMaterializer) return;
    try {
      await this.seriesMaterializer.materialize(locationId, seriesId);
    } catch (error) {
      this.logger.warn(
        { locationId, seriesId, err: (error as Error).name },
        'materialização da série falhou',
      );
    }
  }

  /** Regra 1, passos 5 a 9 (AGE-04.1, AGE-04.2). */
  async update(
    locationId: string,
    postId: string,
    userId: string,
    input: UpdatePostInput,
  ): Promise<PostDetail> {
    const discards = await this.prisma.tenantTransaction((tx) =>
      this.updateWithin(tx, locationId, postId, userId, input),
    );
    await this.dispatch.discard(discards);
    return this.get(locationId, postId);
  }

  /**
   * A edição dentro da transação de quem chama; devolve os preparados a descartar depois do commit.
   * `template`: edita o post-modelo oculto de um item de fila (FIL-02.4), cujos destinos são sempre
   * `DRAFT`.
   */
  async updateWithin(
    tx: TenantTx,
    locationId: string,
    postId: string,
    userId: string,
    input: Omit<UpdatePostInput, 'plannedAt'> & Pick<Partial<UpdatePostInput>, 'plannedAt'>,
    options: { template?: boolean } = {},
  ): Promise<PreparedToDiscard[]> {
    if (input.targets) assertNoDuplicateAccounts(input.targets);

    let discards: PreparedToDiscard[] = [];
    const { post, targets } = await this.lockPost(tx, locationId, postId, options.template);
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
    // O comentário-base vale para todos os destinos, como a legenda (Regra 1.2 da spec 03).
    const commentChanged = input.firstComment !== undefined && input.firstComment !== post.firstComment;
    const plannedChanged =
      input.plannedAt !== undefined &&
      (input.plannedAt === null ? null : new Date(input.plannedAt).getTime()) !==
        (post.plannedAt?.getTime() ?? null);
    const mediaChanged =
      input.mediaAssetIds !== undefined &&
      canonical(input.mediaAssetIds) !== canonical(media.map((m) => m.assetId));
    // Conteúdo-base vale para todos: todos os destinos vivos precisam aceitar mudança.
    if (captionChanged || mediaChanged || commentChanged) {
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

    // Destino novo segue o post: rascunho continua rascunho; num post agendado entra no mesmo
    // horário, com conta ativa e validação (Regra 1.7).
    const removedIds = new Set(removed.map((r) => r.id));
    const live = targets.filter((t) => t.status !== 'CANCELED' && !removedIds.has(t.id));
    const scheduledAt = live.some((t) => t.status !== 'DRAFT') ? post.scheduledAt : null;
    if (scheduledAt && added.length > 0) {
      await this.assertAccountsActive(
        tx,
        locationId,
        added.map((t) => t.accountId),
      );
    }

    const targetsChanged = added.length + changed.length + removed.length > 0;
    const nothingChanged =
      !captionChanged && !mediaChanged && !commentChanged && !plannedChanged && !targetsChanged;
    if (nothingChanged) return discards;

    const now = new Date();
    await tx.post.update({
      where: { id: postId },
      data: {
        ...(captionChanged && { caption: input.caption }),
        ...(commentChanged && { firstComment: input.firstComment }),
        ...(plannedChanged && { plannedAt: input.plannedAt ? new Date(input.plannedAt) : null }),
        version: { increment: 1 },
        updatedBy: userId,
      },
    });
    // Regra 1.8 (AGE-04.3): a preparação da versão anterior deixa de valer; o dispatcher prepara
    // de novo e o que já estava na rede é descartado depois do commit. O dia pretendido e o
    // comentário não entram no que foi preparado (o comentário é lido no envio): mudar só eles
    // leva a preparação para a versão nova, sem refazer nada na rede.
    const preparationChanged =
      captionChanged ||
      mediaChanged ||
      added.length + removed.length > 0 ||
      changed.some(({ row, next }) => preparedDiffers(row, next));
    if (preparationChanged) {
      discards = await this.dispatch.takePrepared(tx, postId);
    } else {
      await tx.postTarget.updateMany({
        where: { postId, locationId, preparedVersion: post.version },
        data: { preparedVersion: post.version + 1 },
      });
    }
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
          firstCommentOverride: next.firstCommentOverride,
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
    const recheck = new Set<string>();
    for (const next of added) {
      const row = await tx.postTarget.create({
        data: targetData(locationId, postId, next, scheduledAt ? 'SCHEDULED' : 'DRAFT', scheduledAt),
        select: { id: true },
      });
      if (scheduledAt) recheck.add(row.id);
    }
    // Regra 3 da spec 03: busca sobre a legenda e os ajustes que valem depois desta edição.
    if (captionChanged || targetsChanged) {
      const overrides = await tx.postTarget.findMany({
        where: { postId, locationId },
        select: { captionOverride: true },
      });
      await tx.post.update({
        where: { id: postId },
        data: { searchText: searchTextOf(input.caption ?? post.caption, overrides) },
      });
    }

    // Regra 1.7: o que já saiu do rascunho e foi mexido passa de novo pelas regras da rede.
    const contentChanged = captionChanged || mediaChanged || commentChanged;
    const changedIds = new Set(changed.map(({ row }) => row.id));
    for (const t of live) {
      if (t.status !== 'DRAFT' && (contentChanged || changedIds.has(t.id))) recheck.add(t.id);
    }
    if (recheck.size > 0) {
      const rows = await tx.postTarget.findMany({
        where: { id: { in: [...recheck] }, locationId },
        select: CHECKED_SELECT,
      });
      const base: PostBase = {
        caption: input.caption ?? post.caption,
        firstComment: input.firstComment !== undefined ? input.firstComment : post.firstComment,
      };
      await this.assertValid(tx, locationId, postId, base, rows);
    }

    // APR-04.1, APR-04.2: conteúdo (legenda, comentário, mídia, contas, formato ou opções) de um
    // post aprovado pede nova aprovação; só o dia pretendido não.
    if (
      post.approvalStatus === 'APPROVED' &&
      (captionChanged || mediaChanged || commentChanged || targetsChanged)
    ) {
      await this.resetApproval(tx, locationId, postId, post.version + 1);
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
          commentChanged,
          plannedChanged,
          added: added.map(auditTarget),
          changed: changed.map(({ row }) => row.id),
          removed: removed.map((row) => row.id),
        },
      },
      tx,
    );
    return discards;
  }

  /** Regra 4 (AGE-04.2, AGE-04.4): ou cancela todos os que faltam sair, ou nenhum. */
  async cancel(locationId: string, postId: string): Promise<PostDetail> {
    await this.applyCancel(locationId, postId);
    return this.get(locationId, postId);
  }

  /** O mesmo que `cancel`, sem devolver o post: a ação em massa reutiliza (CMP-10.3). */
  async applyCancel(locationId: string, postId: string, bulkId?: string): Promise<void> {
    const discards = await this.prisma.tenantTransaction(async (tx) => {
      const { targets } = await this.lockPost(tx, locationId, postId);
      const inFlight = targets.filter((t) => IN_FLIGHT.has(t.status));
      if (inFlight.length > 0) throw postLocked(inFlight.map(locked));

      const toCancel = targets.filter((t) => CANCELABLE.includes(t.status)).map((t) => t.id);
      if (toCancel.length > 0) {
        await tx.postTarget.updateMany({
          where: { id: { in: toCancel }, locationId, status: { in: CANCELABLE } },
          data: { status: 'CANCELED', statusChangedAt: new Date() },
        });
        await markActedBy(tx, postId);
        await this.audit.record(
          {
            action: 'post.canceled',
            entity: 'post',
            entityId: postId,
            data: { targets: toCancel, ...(bulkId && { bulkId }) },
          },
          tx,
        );
      }
      return this.dispatch.takePrepared(tx, postId, toCancel);
    });
    await this.dispatch.discard(discards);
  }

  /**
   * Regra 4 (AGE-04.5): apagar é lógico e não tira o post da rede. No post nativo é o "Remover do
   * CRM" (HIS-02.8): só `deleted_at` e a capa importada liberada (HIS-02.4), sem nada a descartar
   * na rede. Na ação em massa (`bulkId`) o nativo é recusado como as outras ações (HIS-02.7).
   */
  async remove(locationId: string, postId: string, bulkId?: string): Promise<void> {
    const discards = await this.prisma.tenantTransaction(async (tx) => {
      const { post, targets } = await this.lockPost(tx, locationId, postId, false, !bulkId);
      if (!targets.every((t) => t.status === 'DRAFT') && !canPublish()) throw forbidden();
      if (!targets.every((t) => DELETABLE.has(t.status))) throw postNotDeletable();
      await tx.post.update({ where: { id: postId }, data: { deletedAt: new Date() } });
      // A capa importada não fica órfã: volta a PENDING e a limpeza diária apaga linha e objeto.
      if (post.native) await releaseImportedCovers(tx, postId);
      await this.audit.record(
        {
          action: 'post.deleted',
          entity: 'post',
          entityId: postId,
          data: {
            targets: targets.map((t) => ({ id: t.id, status: t.status })),
            ...(bulkId && { bulkId }),
            ...(post.native && { native: true }),
          },
        },
        tx,
      );
      return post.native ? [] : this.dispatch.takePrepared(tx, postId);
    });
    await this.dispatch.discard(discards);
  }

  /**
   * `apagar_post` do conector (MCP-03.7): rascunho ou agendado (destinos em rascunho, agendados ou
   * retidos), numa transação só: cancela o que falta sair e apaga logicamente. Com algum destino
   * enviado, em envio, publicado ou falho, nada muda (`POST_NOT_DELETABLE`).
   */
  async cancelAndRemove(locationId: string, postId: string): Promise<void> {
    const discards = await this.prisma.tenantTransaction(async (tx) => {
      const { targets } = await this.lockPost(tx, locationId, postId);
      const live = targets.filter((t) => t.status !== 'CANCELED');
      if (live.length === 0 || !live.every((t) => CANCELABLE.includes(t.status))) throw postNotDeletable();
      if (!live.every((t) => t.status === 'DRAFT') && !canPublish()) throw forbidden();
      const toCancel = live.filter((t) => t.status !== 'DRAFT').map((t) => t.id);
      if (toCancel.length > 0) {
        await tx.postTarget.updateMany({
          where: { id: { in: toCancel }, locationId, status: { in: CANCELABLE } },
          data: { status: 'CANCELED', statusChangedAt: new Date() },
        });
        await markActedBy(tx, postId);
        await this.audit.record(
          { action: 'post.canceled', entity: 'post', entityId: postId, data: { targets: toCancel } },
          tx,
        );
      }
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
      return this.dispatch.takePrepared(tx, postId);
    });
    await this.dispatch.discard(discards);
  }

  /**
   * Regra 3.3 da spec 03 (CMP-10.2): "Adiar" um post da ação em massa. O horário-base é o menor
   * `run_at` dos destinos que agendar alcança; o novo segue a Regra 2 como um agendamento comum.
   */
  async shift(
    locationId: string,
    postId: string,
    shift: { amount: number; unit: ShiftUnit; timeZone: string },
    bulkId?: string,
  ): Promise<void> {
    const now = new Date();
    const scheduled = await this.prisma.tenantTransaction(async (tx) => {
      const { post, targets } = await this.lockPost(tx, locationId, postId);
      const inFlight = targets.filter((t) => IN_FLIGHT.has(t.status));
      if (inFlight.length > 0) throw postLocked(inFlight.map(locked));
      const affected = targets.filter((t) => SCHEDULABLE.includes(t.status));
      if (affected.length === 0) throw postLocked(targets.map(locked));
      const runAts = affected.flatMap((t) => (t.runAt ? [t.runAt.getTime()] : []));
      if (runAts.length === 0) throw postNotScheduled();

      const at = shiftInstant(Math.min(...runAts), shift.amount, shift.unit, shift.timeZone);
      at.setUTCSeconds(0, 0);
      return this.scheduleLocked(tx, locationId, post, targets, { at: at.toISOString() }, now, {
        bulkId,
      });
    });
    await this.dispatch.discard(scheduled.discards);
    await this.kickIfSoon(locationId, scheduled, now);
  }

  /**
   * Regra 8 (AGE-08.5): nova tentativa manual de um destino `FAILED`. Mesmas regras de publicar
   * agora (conta ativa, validação); as tentativas automáticas zeram e a reserva usa `attempt` novo.
   */
  async retry(locationId: string, postId: string, targetId: string): Promise<PostDetail> {
    const now = new Date();
    const { scheduled, discards } = await this.prisma.tenantTransaction(async (tx) => {
      const { post, targets } = await this.lockPost(tx, locationId, postId);
      const target = targets.find((t) => t.id === targetId);
      if (!target) throw postNotFound();
      if (target.status !== 'FAILED') throw notRetryable();
      await this.assertAccountsActive(tx, locationId, [target.accountId]);
      await this.assertValid(tx, locationId, postId, post, [{ ...target, runAt: now }]);

      await tx.postTarget.updateMany({
        where: { id: targetId, locationId, status: 'FAILED' },
        data: {
          status: 'SCHEDULED',
          runAt: now,
          autoRetries: 0,
          nextAttemptAt: null,
          failureReason: null,
          failureMessage: null,
          holdReason: null,
          statusChangedAt: now,
        },
      });
      await this.audit.record(
        {
          action: 'post_target.retried',
          entity: 'post_target',
          entityId: targetId,
          data: { postId, accountId: target.accountId, platform: target.platform },
        },
        tx,
      );
      const discards = await this.dispatch.takePrepared(tx, postId, [targetId]);
      return { scheduled: { at: now, targetIds: [targetId], discards }, discards };
    });
    await this.dispatch.discard(discards);
    await this.kickIfSoon(locationId, scheduled, now);
    return this.get(locationId, postId);
  }

  /**
   * Regra 9 (AGE-09.4): decisão sobre um destino retido com o horário vencido. Publicar agora e
   * reagendar seguem a Regra 2 só para ele; cancelar o encerra.
   */
  async resolve(
    locationId: string,
    postId: string,
    targetId: string,
    input: ResolveOverdueInput,
  ): Promise<PostDetail> {
    const now = new Date();
    const { scheduled, discards } = await this.prisma.tenantTransaction(async (tx) => {
      const { post, targets } = await this.lockPost(tx, locationId, postId);
      const target = targets.find((t) => t.id === targetId);
      if (!target) throw postNotFound();
      if (target.status !== 'ON_HOLD' || target.holdReason !== 'OVERDUE') throw notOverdue();

      let scheduled: Scheduled | null = null;
      let discards: PreparedToDiscard[];
      if (input.action === 'CANCEL') {
        await tx.postTarget.updateMany({
          where: { id: targetId, locationId, status: 'ON_HOLD' },
          data: { status: 'CANCELED', holdReason: null, statusChangedAt: now },
        });
        await markActedBy(tx, postId);
        discards = await this.dispatch.takePrepared(tx, postId, [targetId]);
      } else {
        const when = input.action === 'PUBLISH_NOW' ? { now: true as const } : { at: input.at };
        scheduled = await this.scheduleLocked(tx, locationId, post, [target], when, now, false);
        discards = scheduled.discards;
      }
      await this.audit.record(
        {
          action: 'post_target.overdue_resolved',
          entity: 'post_target',
          entityId: targetId,
          data: {
            postId,
            accountId: target.accountId,
            platform: target.platform,
            action: input.action,
            ...(scheduled && { at: scheduled.at.toISOString() }),
          },
        },
        tx,
      );
      return { scheduled, discards };
    });
    await this.dispatch.discard(discards);
    await this.kickIfSoon(locationId, scheduled, now);
    return this.get(locationId, postId);
  }

  /** AGE-11.1: o intervalo é de dias no fuso da sub-conta e filtra pelo horário do post. */
  async list(locationId: string, query: ListPostsQueryInput): Promise<Paginated<PostSummary>> {
    const { page, pageSize } = query;
    const where = await this.listWhere(locationId, query);
    const [rows, total] = await Promise.all([
      this.prisma.db.post.findMany({
        where,
        include: POST_SUMMARY_INCLUDE,
        orderBy: LIST_ORDER,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.db.post.count({ where }),
    ]);
    const mediaUrl = this.env.MEDIA_PUBLIC_URL;
    return { items: rows.map((row) => toPostSummary(row, mediaUrl)), page, pageSize, total };
  }

  /**
   * CMP-10.1, CMP-10.5: ids de "todos os que atendem aos filtros", na ordem da lista, até um a mais
   * que o teto da ação em massa (o front avisa sem mandar a ação). A paginação da query é ignorada.
   */
  async ids(locationId: string, query: ListPostsQueryInput): Promise<PostIdsResponse> {
    const where = await this.listWhere(locationId, query);
    const [rows, total] = await Promise.all([
      this.prisma.db.post.findMany({
        where,
        orderBy: LIST_ORDER,
        take: BULK_MAX_POSTS + 1,
        select: { id: true },
      }),
      this.prisma.db.post.count({ where }),
    ]);
    return { ids: rows.map((row) => row.id), total };
  }

  /** Filtros da lista e dos ids (AGE-11.1, CMP-03.1, CMP-03.2). */
  private async listWhere(locationId: string, query: ListPostsQueryInput): Promise<Prisma.PostWhereInput> {
    const { from, to, status, accountIds, platform, q, approval, categoryIds, tagIds, origins, collab } =
      query;
    // CAT-06.2: categoria ou tag de outra sub-conta (ou apagada) no filtro → 404.
    await assertLabelFilterExists(this.prisma.db, locationId, { categoryIds, tagIds });
    let range: Prisma.DateTimeNullableFilter | undefined;
    if (from || to) {
      const location = await this.prisma.db.location.findFirstOrThrow({
        where: { id: locationId },
        select: { timezone: true },
      });
      range = {
        ...(from && { gte: startOfDayInTimeZone(from, location.timezone) }),
        ...(to && { lt: startOfDayInTimeZone(to, location.timezone, 1) }),
      };
    }
    return {
      locationId,
      deletedAt: null,
      // LOP-02: o post-modelo da série nunca aparece.
      isSeriesTemplate: false,
      AND: [
        // Como no calendário: o horário agendado ou, sem ele, o dia pretendido (CMP-08.1).
        ...(range ? [{ OR: [{ scheduledAt: range }, { scheduledAt: null, plannedAt: range }] }] : []),
        // CAT-04.2: categoria (ou "Sem categoria"), qualquer uma das tags, origem.
        ...labelFilterWhere({ categoryIds, tagIds, origins }),
        // COL-04.2: "Em colaboração" pelos destinos com colaboradores (lista dos posts com collab).
        ...(collab ? [await this.collabWhere(locationId, collab)] : []),
      ],
      ...(status && { status: { in: status } }),
      // APR-02.5: "Aguardando aprovação" junta a etapa interna e a do cliente.
      ...(approval && { approvalStatus: { in: [...APPROVAL_FILTER_STATUSES[approval]] } }),
      // CMP-03.2: `contains` vira `LIKE '%termo%'` sem escapar curingas; `\` é o escape padrão do Postgres.
      ...(q && { searchText: { contains: escapeLike(normalizeSearch(q)) } }),
      ...((accountIds || platform) && {
        targets: {
          some: { ...(accountIds && { accountId: { in: accountIds } }), ...(platform && { platform }) },
        },
      }),
    };
  }

  /**
   * COL-04.2: posts da sub-conta com algum destino em colaboração, por SQL parametrizado (o filtro de
   * `jsonb` não tem forma no Prisma). `yes` → entre eles; `no` → fora deles.
   */
  private async collabWhere(locationId: string, collab: 'yes' | 'no'): Promise<Prisma.PostWhereInput> {
    const rows = await this.prisma.tenantTransaction(
      (tx) => tx.$queryRaw<{ id: string }[]>`
        SELECT p.id FROM posts p
        WHERE p.location_id = ${locationId}::uuid AND p.deleted_at IS NULL
          AND ${postCollabFilterSql('yes', Prisma.sql`p`)}`,
    );
    const ids = rows.map((row) => row.id);
    return collab === 'yes' ? { id: { in: ids } } : { id: { notIn: ids } };
  }

  /** AGE-11.2, AGE-11.3 */
  async get(locationId: string, postId: string): Promise<PostDetail> {
    const post = await this.prisma.db.post.findFirst({
      where: { id: postId, locationId, deletedAt: null, isSeriesTemplate: false },
      include: POST_DETAIL_INCLUDE,
    });
    if (!post) throw postNotFound();
    return toPostDetail(post, this.env.MEDIA_PUBLIC_URL);
  }

  /** Regra 2, passos 1 a 5 e 7, com o post e os destinos já travados. */
  private async scheduleLocked(
    tx: TenantTx,
    locationId: string,
    post: { id: string; scheduledAt: Date | null } & PostBase,
    targets: LockedRow[],
    input: ScheduleInputData,
    now: Date,
    /** Falso quando quem chama registra a própria ação (decisão sobre vencido, AGE-09.4). */
    audit: AuditOption = {},
    /**
     * Quem agenda: a pessoa do contexto (agendar, reagendar, mover, adiar) fica em `updated_by`, e o
     * replanejamento da fila trata o post como mexido (FIL-04.3). `null`: o sistema (série, fila) ou a
     * criação, que já guarda o autor.
     */
    by: string | null = tenantContext.get().userId ?? null,
  ): Promise<Scheduled> {
    const inFlight = targets.filter((t) => IN_FLIGHT.has(t.status));
    if (inFlight.length > 0) throw postLocked(inFlight.map(locked));
    const affected = targets.filter((t) => SCHEDULABLE.includes(t.status));
    if (affected.length === 0) throw postLocked(targets.map(locked));

    const at = resolveAt(input, now);
    await this.assertAccountsActive(
      tx,
      locationId,
      affected.map((t) => t.accountId),
    );
    await this.assertValid(
      tx,
      locationId,
      post.id,
      post,
      affected.map((t) => ({ ...t, runAt: at })),
    );

    const targetIds = affected.map((t) => t.id);
    await tx.postTarget.updateMany({
      where: { id: { in: targetIds }, locationId, status: { in: SCHEDULABLE } },
      data: { status: 'SCHEDULED', runAt: at, holdReason: null, autoRetries: 0, statusChangedAt: now },
    });
    // CMP-08.1: o dia pretendido acompanha o horário agendado.
    await tx.post.update({
      where: { id: post.id },
      data: { plannedAt: at, ...(by && { updatedBy: by }) },
    });
    if (audit) {
      await this.audit.record(
        {
          action: post.scheduledAt ? 'post.rescheduled' : 'post.scheduled',
          entity: 'post',
          entityId: post.id,
          data: { at: at.toISOString(), targetIds, ...(audit.bulkId && { bulkId: audit.bulkId }) },
        },
        tx,
      );
    }
    // Um preparado feito para outro horário pode vencer na rede (o container do Instagram dura
    // 24 h): o novo horário prepara de novo, perto dele.
    const discards = await this.dispatch.takePrepared(tx, post.id, targetIds);
    return { at, targetIds, discards };
  }

  /**
   * APR-02.3: quem publica, ao agendar, aprova (interno) ou manda ao cliente (interno e cliente). Nos
   * outros modos e status a transição não vale e nada muda: a trava do envio decide (APR-05.3).
   */
  private async autoApprove(tx: TenantTx, locationId: string, postId: string, userId: string) {
    const mode = await approvalModeOf(tx, locationId);
    if (mode === 'NONE') return;
    const post = await tx.post.findFirstOrThrow({
      where: { id: postId, locationId },
      select: { version: true, approvalStatus: true },
    });
    // MCP-03.3: o conector nunca aprova nem manda ao cliente. Agenda como um EDITOR que envia para
    // aprovação: nos modos com etapa interna o post fica `PENDING_INTERNAL`; no modo `CLIENT` fica
    // como está (a equipe envia ao cliente) e a trava do envio segura a publicação (APR-05.3).
    const viaConnector = !!tenantContext.get().mcpAuthorizationId;
    await applyApprovalStep(tx, this.audit, {
      locationId,
      postId,
      postVersion: post.version,
      mode,
      from: post.approvalStatus,
      action: viaConnector ? 'SUBMIT' : 'AUTO_APPROVE',
      actor: viaConnector ? 'EDITOR' : 'MANAGER',
      by: { kind: 'USER', userId },
    });
  }

  /** APR-04.1: volta à primeira etapa do modo; no INTERNAL, quem publica mantém `APPROVED`. */
  private async resetApproval(tx: TenantTx, locationId: string, postId: string, postVersion: number) {
    const mode = await approvalModeOf(tx, locationId);
    if (mode === 'NONE') return;
    await applyApprovalStep(tx, this.audit, {
      locationId,
      postId,
      postVersion,
      mode,
      from: 'APPROVED',
      action: 'RESET',
      // MCP-03.3: a edição pelo conector conta como de um EDITOR (volta à primeira etapa).
      actor: canPublish() && !tenantContext.get().mcpAuthorizationId ? 'MANAGER' : 'EDITOR',
      // No histórico, o reinício é do sistema (APR-04.1); a auditoria guarda quem editou.
      by: { kind: 'SYSTEM' },
    });
  }

  /** Regra 2.6: depois do commit. Falhar aqui não desfaz o agendamento: o ciclo de 5 s cobre. */
  private async kickIfSoon(locationId: string, scheduled: Scheduled | null, now: Date): Promise<void> {
    if (!scheduled || scheduled.at.getTime() > now.getTime() + KICK_WINDOW_MS) return;
    try {
      await this.dispatcher.kick(locationId, scheduled.targetIds);
    } catch (error) {
      this.logger.warn({ locationId, err: (error as Error).name }, 'dispatcher kick falhou');
    }
  }

  /** Regra 2.3 (AGE-03.3). */
  private async assertAccountsActive(tx: TenantTx, locationId: string, accountIds: string[]) {
    const accounts = await tx.socialAccount.findMany({
      where: { id: { in: accountIds }, locationId },
      select: { id: true, name: true, status: true },
    });
    const inactive = accounts.filter((a) => a.status !== 'ACTIVE');
    if (inactive.length > 0) {
      throw accountNotActive(inactive.map((a) => ({ accountId: a.id, name: a.name, status: a.status })));
    }
  }

  /** Regra 3 (AGE-02.1, AGE-02.2, AGE-NF5): regras da rede e limite diário contado no banco. */
  private async assertValid(
    tx: TenantTx,
    locationId: string,
    postId: string,
    base: PostBase,
    targets: CheckedTarget[],
  ): Promise<void> {
    const problems = await this.targetIssues(tx, locationId, postId, base, targets, true);
    if (problems.length > 0) throw postValidationFailed(problems);
  }

  /**
   * FIL-02.3: as regras das redes que não dependem do horário (formato, mídia, legenda, opções e
   * tamanho do comentário) nos destinos não cancelados do post, como no agendar, sem o limite diário
   * nem a permissão de comentar (essas o agendamento de cada horário confere).
   */
  async contentIssues(tx: TenantTx, locationId: string, postId: string): Promise<TargetIssues[]> {
    const post = await tx.post.findFirstOrThrow({
      where: { id: postId, locationId },
      select: { caption: true, firstComment: true },
    });
    const targets = await tx.postTarget.findMany({
      where: { postId, locationId, status: { not: 'CANCELED' } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: CHECKED_SELECT,
    });
    return this.targetIssues(tx, locationId, postId, post, targets, false);
  }

  /** Problemas por destino; `timed` acrescenta o limite diário e a permissão de comentar. */
  private async targetIssues(
    tx: TenantTx,
    locationId: string,
    postId: string,
    base: PostBase,
    targets: CheckedTarget[],
    timed: boolean,
  ): Promise<TargetIssues[]> {
    const media: MediaForValidation[] = (
      await tx.postMedia.findMany({
        where: { postId, locationId },
        orderBy: { position: 'asc' },
        select: {
          asset: {
            select: { kind: true, mime: true, sizeBytes: true, width: true, height: true, durationMs: true },
          },
        },
      })
    ).map(({ asset }) => ({ ...asset, sizeBytes: Number(asset.sizeBytes) }));

    const commentOf = (t: CheckedTarget) =>
      effectiveComment(t.platform, t.firstCommentOverride, base.firstComment);
    // Permissão de comentar pelos escopos do grant de cada conta (CMP-11.5, decisão do dono).
    const commenting = timed ? targets.filter((t) => commentOf(t) !== '') : [];
    const grants = new Map(
      (commenting.length === 0
        ? []
        : await tx.socialAccount.findMany({
            where: { id: { in: commenting.map((t) => t.accountId) }, locationId },
            select: { id: true, authProvider: true, grant: { select: { scopes: true } } },
          })
      ).map((a) => [a.id, a]),
    );

    // COL-01.2: o próprio @ da conta que publica não pode ser colaborador.
    const usernames = await this.instagramUsernames(
      tx,
      locationId,
      targets.filter((t) => t.platform === 'INSTAGRAM').map((t) => t.accountId),
    );

    const problems: TargetIssues[] = [];
    for (const t of targets) {
      const format = t.format as Parameters<typeof validateTarget>[0]['format'];
      const issues = validateTarget({
        platform: t.platform,
        format,
        caption: t.captionOverride ?? base.caption,
        media,
        options: t.options,
        account: { username: usernames.get(t.accountId) ?? null },
      });
      const comment = commentOf(t);
      if (comment !== '') {
        issues.push(...validateComment(t.platform, comment));
        const account = grants.get(t.accountId);
        if (
          timed &&
          (!account?.grant || !hasCommentScopes(account.authProvider, t.platform, account.grant.scopes))
        ) {
          issues.push(commentPermissionIssue(t.platform));
        }
      }
      const limit = POST_RULES[t.platform][format]?.dailyLimit;
      if (timed && limit !== undefined && t.runAt) {
        const used = await tx.postTarget.count({
          where: {
            locationId,
            accountId: t.accountId,
            id: { not: t.id },
            status: { in: COUNTS_FOR_DAILY_LIMIT },
            runAt: { gt: new Date(t.runAt.getTime() - DAY_MS), lte: t.runAt },
          },
        });
        if (used >= limit) issues.push(dailyLimitIssue(t.platform, limit));
      }
      if (issues.length > 0) problems.push({ accountId: t.accountId, targetId: t.id, issues });
    }
    return problems;
  }

  /**
   * Trava o post e depois os destinos (a ordem do gatilho de agregação), e os relê. A reserva do
   * dispatcher espera esta trava e reavalia o horário (Regra 5.2). Todo ponto de escrita de conteúdo
   * ou agenda passa por aqui: o post nativo é recusado (`assertNotNative`, HIS-02.7), menos no
   * "Remover do CRM" (`allowNative`, HIS-02.8).
   */
  private async lockPost(
    tx: TenantTx,
    locationId: string,
    postId: string,
    template = false,
    allowNative = false,
  ) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM posts
      WHERE id = ${postId}::uuid AND location_id = ${locationId}::uuid AND deleted_at IS NULL
        AND is_series_template = ${template}
      FOR UPDATE`;
    if (rows.length === 0) throw postNotFound();
    await tx.$queryRaw`SELECT id FROM post_targets WHERE post_id = ${postId}::uuid FOR UPDATE`;
    const post = await tx.post.findFirstOrThrow({ where: { id: postId, locationId } });
    if (!allowNative) assertNotNative(post);
    const targets: LockedRow[] = await tx.postTarget.findMany({
      where: { postId, locationId },
      select: LOCKED_SELECT,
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
      select: { id: true, platform: true, username: true },
    });
    const accountOf = new Map(accounts.map((a) => [a.id, a]));
    const resolved: ResolvedTarget[] = [];
    for (const [index, input] of inputs.entries()) {
      const account = accountOf.get(input.accountId);
      if (!account) throw socialAccountNotFound();
      const { platform } = account;
      const path = `targets.${index}.options`;
      const options = POST_OPTIONS_SCHEMAS[platform].safeParse(input.options);
      if (!options.success) {
        throw validationError('As opções não são desta rede', {
          issues: optionIssues(platform, input.options, options.error.issues, path),
        });
      }
      const data = options.data as Record<string, unknown>;
      // COL-01.2, COL-01.3: formato, quantidade, repetição e o próprio @ da conta, já na gravação.
      const collab = collaboratorIssues({
        platform,
        format: input.format,
        collaborators: Array.isArray(data.collaborators) ? (data.collaborators as string[]) : [],
        accountUsername: account.username,
      });
      if (collab.length > 0) {
        throw validationError('Colaboradores inválidos', {
          issues: collab.map((issue) => ({
            path: `targets.${index}.${issue.field}`,
            message: issue.message,
          })),
        });
      }
      resolved.push({ ...input, platform, options: data });
    }
    return resolved;
  }

  /** `@` das contas do Instagram (COL-01.2), para recusar o próprio @ como colaborador. */
  private async instagramUsernames(
    tx: TenantTx,
    locationId: string,
    accountIds: string[],
  ): Promise<Map<string, string | null>> {
    if (accountIds.length === 0) return new Map();
    const rows = await tx.socialAccount.findMany({
      where: { id: { in: accountIds }, locationId },
      select: { id: true, username: true },
    });
    return new Map(rows.map((row) => [row.id, row.username]));
  }

  /** Regra 1, passo 2 (AGE-01.3). */
  private async assertAssetsReady(tx: TenantTx, locationId: string, assetIds: string[]): Promise<void> {
    if (assetIds.length === 0) return;
    if (new Set(assetIds).size !== assetIds.length)
      throw validationError('A mesma mídia aparece mais de uma vez');
    const assets = await tx.asset.findMany({
      // HIS-02.5: a capa importada da rede não entra em post novo (a mesma resposta da inexistente).
      where: { id: { in: assetIds }, locationId, imported: false },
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

const LOCKED_SELECT = {
  id: true,
  accountId: true,
  platform: true,
  status: true,
  holdReason: true,
  format: true,
  captionOverride: true,
  firstCommentOverride: true,
  options: true,
  runAt: true,
} as const satisfies Prisma.PostTargetSelect;

const LIST_ORDER = [
  { scheduledAt: { sort: 'asc', nulls: 'last' } },
  { createdAt: 'desc' },
  { id: 'asc' },
] satisfies Prisma.PostOrderByWithRelationInput[];

const CHECKED_SELECT = {
  id: true,
  accountId: true,
  platform: true,
  format: true,
  captionOverride: true,
  firstCommentOverride: true,
  options: true,
  runAt: true,
} as const satisfies Prisma.PostTargetSelect;

/**
 * Regra 1.3 da spec 03: legenda-base e ajustes de todos os destinos (cancelados também, para o
 * resultado não depender do histórico), sem acento nem maiúsculas.
 */
function searchTextOf(caption: string, targets: { captionOverride: string | null }[]): string {
  const overrides = targets.map((t) => t.captionOverride).filter((c): c is string => !!c);
  return normalizeSearch([caption, ...overrides].join('\n'));
}

/** Regra 2.2: truncado ao minuto; `now: true` é o instante do pedido (AGE-03.4). */
function resolveAt(input: ScheduleInputData, now: Date): Date {
  if (input.now) return now;
  // Limites conferidos no horário pedido; o minuto em curso continua aceito depois de truncar.
  const at = new Date(input.at!);
  if (at.getTime() < now.getTime() - CLOCK_SKEW_MS) throw scheduleInPast();
  if (at.getTime() > now.getTime() + MAX_AHEAD_MS) throw scheduleTooFar();
  at.setUTCSeconds(0, 0);
  return at;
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

/** O que a preparação na rede usa (formato, legenda e opções); o comentário fica de fora. */
function preparedDiffers(row: LockedRow, next: ResolvedTarget): boolean {
  return (
    row.format !== next.format ||
    row.captionOverride !== next.captionOverride ||
    canonical(normalizedOptions(next.platform, row.options)) !==
      canonical(normalizedOptions(next.platform, next.options))
  );
}

/**
 * Opções no schema da rede, com os padrões aplicados: um destino gravado antes de um campo com
 * padrão existir (`{}` no Instagram antes da spec 16) equivale ao mesmo destino com o padrão
 * (`{collaborators: []}`) e não conta como mudança (COL-01.6). Sem passar no schema, o valor cru.
 */
function normalizedOptions(platform: SocialPlatform, options: unknown): unknown {
  const parsed = POST_OPTIONS_SCHEMAS[platform].safeParse(options ?? {});
  return parsed.success ? parsed.data : options;
}

function differs(row: LockedRow, next: ResolvedTarget): boolean {
  return preparedDiffers(row, next) || row.firstCommentOverride !== next.firstCommentOverride;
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
    firstCommentOverride: target.firstCommentOverride,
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

/**
 * Ação de pessoa sobre o post sem mudar o conteúdo (cancelar destinos): marca `updated_by` com quem
 * agiu, para o replanejamento da fila não o tratar como intocado (FIL-04.3). Sem pessoa, nada.
 */
async function markActedBy(tx: TenantTx, postId: string): Promise<void> {
  const { userId } = tenantContext.get();
  if (userId) await tx.post.update({ where: { id: postId }, data: { updatedBy: userId } });
}

/**
 * Problemas das opções recusadas pelo schema da rede. Colaboradores têm a mensagem da spec 16
 * (COL-01.2, COL-01.3); o resto, a genérica "Opções de outra rede".
 */
function optionIssues(
  platform: SocialPlatform,
  raw: unknown,
  problems: readonly { path: PropertyKey[]; message: string }[],
  path: string,
): { path: string; message: string }[] {
  const hasCollaborators =
    typeof raw === 'object' && raw !== null && 'collaborators' in (raw as Record<string, unknown>);
  if (platform !== 'INSTAGRAM' && hasCollaborators) {
    return [{ path: `${path}.collaborators`, message: COLLAB_MESSAGES.ONLY_INSTAGRAM }];
  }
  const collab = problems.filter((problem) => problem.path[0] === 'collaborators');
  if (collab.length > 0) {
    return collab.map((problem) => ({
      path: `${path}.${problem.path.map(String).join('.')}`,
      message: problem.message,
    }));
  }
  return [{ path, message: 'Opções de outra rede' }];
}
