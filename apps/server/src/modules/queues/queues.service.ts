import {
  addDays,
  isoWeekdayOfDate,
  localDate,
  type PostDetail,
  type PostLabels,
  type PostLabelsInput,
  type PostStatus,
  QUEUE_HORIZON_DAYS,
  QUEUE_ITEMS_MAX,
  QUEUES_PER_LOCATION_MAX,
  type QueueDetail,
  type QueueItemCreateInput,
  type QueueItemSummary,
  type QueueItemUpdateInput,
  type QueueOrderInput,
  type QueuePlanResponse,
  type QueuePlanSlot,
  type QueueSettingsInput,
  type QueueSettingsUpdateInput,
  queueSlots,
  type QueueState,
  type QueueSummary,
  type SocialPlatform,
} from '@crmsociais/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { Prisma } from '../../generated/prisma/client';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { DispatchService, type PreparedToDiscard } from '../posts/dispatch.service';
import { isUniqueViolation } from '../posts/occurrences';
import { captionPreview, POST_DETAIL_INCLUDE, thumbnailOf, toPostDetail } from '../posts/post-view';
import { assertNotNative, postNotFound, validationError } from '../posts/posts.errors';
import { PostsService } from '../posts/posts.service';
import { createFromContent, readContent } from '../posts/series-store';
import { labelsAuditData, readPostLabels, writePostLabels } from '../labels/label-store';
import { QueueFillService } from './queue-fill.service';
import { itemUses, lockQueue, toSlotInputs, toSlotNumbers } from './queue-store';
import {
  queueItemInvalid,
  queueItemLimitReached,
  queueItemNotFound,
  queueLimitReached,
  queueNameTaken,
  queueNotFound,
  queueSourceNotDraft,
} from './queues.errors';

const WRITE_TX = { maxWait: 5_000, timeout: 60_000 };
/** Os posts que ainda vão sair: o "próximo" da lista (FIL-01.2). */
const UPCOMING: PostStatus[] = ['DRAFT', 'SCHEDULED', 'ON_HOLD'];

const QUEUE_SELECT = {
  id: true,
  name: true,
  slots: true,
  recycle: true,
  minRepeatDays: true,
  prioritizeNew: true,
  pausedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ContentQueueSelect;
type QueueRecord = Prisma.ContentQueueGetPayload<{ select: typeof QUEUE_SELECT }>;

/** O que muda o plano (FIL-04.3); o nome não. */
const PLANNING_FIELDS = ['slots', 'recycle', 'minRepeatDays', 'prioritizeNew'] as const;

/** Depois do commit: descartar os preparados e, com a fila ativa, preencher de novo. */
interface Replanned {
  discards: PreparedToDiscard[];
  fill: boolean;
}

const iso = (value: Date | null) => value?.toISOString() ?? null;

/**
 * Filas evergreen da sub-conta (spec 11, seção 3.5). O RLS limita tudo a ela; o `locationId` nos
 * filtros é a segunda barreira. Toda escrita trava a fila primeiro (`lockQueue`) e, quando muda o
 * plano, retira os posts intocados na mesma transação e preenche depois do commit (FIL-04.3).
 */
@Injectable()
export class QueuesService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly posts: PostsService,
    private readonly fill: QueueFillService,
    private readonly audit: AuditService,
    private readonly dispatch: DispatchService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  // ------------------------------------------------------------------------------------------
  // Leituras (FIL-01.2, FIL-02.5, FIL-04.1)
  // ------------------------------------------------------------------------------------------

  async list(locationId: string): Promise<{ items: QueueSummary[] }> {
    return this.prisma.tenantTransaction(async (tx) => {
      const queues = await tx.contentQueue.findMany({
        where: { locationId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: QUEUE_SELECT,
      });
      const stats = await this.queueStats(
        tx,
        locationId,
        queues.map((q) => q.id),
      );
      return { items: queues.map((q) => toSummary(q, stats.get(q.id))) };
    });
  }

  async get(locationId: string, queueId: string): Promise<QueueDetail> {
    return this.prisma.tenantTransaction(async (tx) => {
      const queue = await tx.contentQueue.findFirst({
        where: { id: queueId, locationId },
        select: QUEUE_SELECT,
      });
      if (!queue) throw queueNotFound();
      const stats = await this.queueStats(tx, locationId, [queueId]);
      return {
        ...toSummary(queue, stats.get(queueId)),
        items: await this.itemSummaries(tx, locationId, queue),
      };
    });
  }

  /**
   * FIL-04.1: os horários de hoje a hoje + 27 dias, agrupados em semanas de segunda a domingo (`start`
   * = a segunda, dia local), com o estado de cada um.
   */
  async plan(locationId: string, queueId: string, now = new Date()): Promise<QueuePlanResponse> {
    return this.prisma.tenantTransaction(async (tx) => {
      const queue = await tx.contentQueue.findFirst({
        where: { id: queueId, locationId },
        select: { slots: true },
      });
      if (!queue) throw queueNotFound();
      const { timezone } = await tx.location.findFirstOrThrow({
        where: { id: locationId },
        select: { timezone: true },
      });
      const today = localDate(now, timezone);
      const slots = queueSlots(queue.slots, today, addDays(today, QUEUE_HORIZON_DAYS - 1), timezone).filter(
        (at) => at.getTime() > now.getTime(),
      );
      const posts = await tx.post.findMany({
        where: { locationId, queueId, queueSlotAt: { in: slots } },
        select: {
          id: true,
          caption: true,
          status: true,
          deletedAt: true,
          queueSlotAt: true,
          targets: { where: { status: { not: 'CANCELED' } }, select: { platform: true } },
        },
      });
      const bySlot = new Map(posts.map((p) => [p.queueSlotAt!.getTime(), p]));
      // Semanas de segunda a domingo (dia local), da semana de hoje até a do último dia do horizonte.
      const monday = (date: string) => addDays(date, 1 - isoWeekdayOfDate(date));
      const last = monday(addDays(today, QUEUE_HORIZON_DAYS - 1));
      const weeks: { start: string; slots: QueuePlanSlot[] }[] = [];
      for (let start = monday(today); start <= last; start = addDays(start, 7)) {
        weeks.push({ start, slots: [] });
      }
      for (const at of slots) {
        const start = monday(localDate(at, timezone));
        const week = weeks.find((w) => w.start === start);
        if (!week) continue;
        const post = bySlot.get(at.getTime());
        if (!post) week.slots.push({ at: at.toISOString(), state: 'EMPTY' });
        else if (post.deletedAt) week.slots.push({ at: at.toISOString(), state: 'SKIPPED' });
        else {
          week.slots.push({
            at: at.toISOString(),
            state: 'FILLED',
            post: {
              id: post.id,
              excerpt: captionPreview(post.caption),
              platforms: platformsOf(post.targets),
              status: post.status,
            },
          });
        }
      }
      return { timezone, weeks };
    });
  }

  /** O conteúdo do item no formato do `PostDetail`, para o composer (seção 3.5). */
  async getItem(locationId: string, queueId: string, itemId: string): Promise<PostDetail> {
    const item = await this.prisma.db.contentQueueItem.findFirst({
      where: { id: itemId, queueId, locationId },
      select: { templatePostId: true, queue: { select: { id: true, name: true } } },
    });
    if (!item) throw queueItemNotFound();
    const template = await this.prisma.db.post.findFirst({
      where: { id: item.templatePostId, locationId, deletedAt: null },
      include: POST_DETAIL_INCLUDE,
    });
    if (!template) throw queueItemNotFound();
    return {
      ...toPostDetail(template, this.env.MEDIA_PUBLIC_URL),
      queueId: item.queue.id,
      queue: item.queue,
      origin: 'QUEUE',
    };
  }

  // ------------------------------------------------------------------------------------------
  // Fila (FIL-01)
  // ------------------------------------------------------------------------------------------

  async create(locationId: string, userId: string, input: QueueSettingsInput): Promise<QueueDetail> {
    const queueId = await this.prisma.tenantTransaction(async (tx) => {
      // A trava da sub-conta serializa quem cria filas nela: o teto vale com pedidos simultâneos.
      await tx.$queryRaw`SELECT id FROM locations WHERE id = ${locationId}::uuid FOR NO KEY UPDATE`;
      if ((await tx.contentQueue.count({ where: { locationId } })) >= QUEUES_PER_LOCATION_MAX) {
        throw queueLimitReached();
      }
      const queue = await nameTaken(() =>
        tx.contentQueue.create({
          data: {
            locationId,
            name: input.name,
            slots: toSlotNumbers(input.slots),
            recycle: input.recycle,
            minRepeatDays: input.minRepeatDays,
            prioritizeNew: input.prioritizeNew,
            createdBy: userId,
          },
          select: { id: true },
        }),
      );
      await this.audit.record(
        {
          action: 'queue.created',
          entity: 'queue',
          entityId: queue.id,
          data: {
            slots: input.slots.length,
            recycle: input.recycle,
            minRepeatDays: input.minRepeatDays,
            prioritizeNew: input.prioritizeNew,
          },
        },
        tx,
      );
      return queue.id;
    });
    await this.fill.fillQuietly(locationId, queueId);
    return this.get(locationId, queueId);
  }

  async update(locationId: string, queueId: string, input: QueueSettingsUpdateInput): Promise<QueueDetail> {
    const replanned = await this.write(locationId, queueId, async (tx, queue) => {
      const slots = input.slots && toSlotNumbers(input.slots);
      const current = {
        slots: [...queue.slots].sort((a, b) => a - b),
        recycle: queue.recycle,
        minRepeatDays: queue.min_repeat_days,
        prioritizeNew: queue.prioritize_new,
      };
      const next = { ...input, ...(slots && { slots }) };
      const changed = PLANNING_FIELDS.filter(
        (field) =>
          next[field] !== undefined && JSON.stringify(next[field]) !== JSON.stringify(current[field]),
      );
      await nameTaken(() =>
        tx.contentQueue.update({
          where: { id: queueId },
          data: {
            ...(input.name !== undefined && { name: input.name }),
            ...(slots && { slots }),
            ...(input.recycle !== undefined && { recycle: input.recycle }),
            ...(input.minRepeatDays !== undefined && { minRepeatDays: input.minRepeatDays }),
            ...(input.prioritizeNew !== undefined && { prioritizeNew: input.prioritizeNew }),
          },
        }),
      );
      await this.audit.record(
        {
          action: 'queue.updated',
          entity: 'queue',
          entityId: queueId,
          data: { fields: Object.keys(input), ...(slots && { slots: slots.length }) },
        },
        tx,
      );
      return changed.length > 0;
    });
    return this.after(locationId, queueId, replanned);
  }

  /** FIL-01.4: para de preencher e retira os futuros intocados. */
  async pause(locationId: string, queueId: string): Promise<QueueDetail> {
    const replanned = await this.write(locationId, queueId, async (tx, queue) => {
      if (queue.paused_at) return false;
      await tx.contentQueue.update({ where: { id: queueId }, data: { pausedAt: new Date() } });
      await this.audit.record({ action: 'queue.paused', entity: 'queue', entityId: queueId }, tx);
      queue.paused_at = new Date();
      return true;
    });
    return this.after(locationId, queueId, replanned);
  }

  /** FIL-01.4: volta a preencher. */
  async resume(locationId: string, queueId: string): Promise<QueueDetail> {
    const resumed = await this.prisma.tenantTransaction(async (tx) => {
      const queue = await lockQueue(tx, locationId, queueId);
      if (!queue) throw queueNotFound();
      if (!queue.paused_at) return false;
      await tx.contentQueue.update({ where: { id: queueId }, data: { pausedAt: null } });
      await this.audit.record({ action: 'queue.resumed', entity: 'queue', entityId: queueId }, tx);
      return true;
    }, WRITE_TX);
    if (resumed) await this.fill.fillQuietly(locationId, queueId);
    return this.get(locationId, queueId);
  }

  /**
   * FIL-01.5: retira os futuros intocados, apaga (lógico) os modelos dos itens e a fila. As FKs
   * soltam os posts que ficam (publicados e mexidos), que viram posts comuns.
   */
  async remove(locationId: string, queueId: string): Promise<void> {
    const discards = await this.prisma.tenantTransaction(async (tx) => {
      const queue = await lockQueue(tx, locationId, queueId);
      if (!queue) throw queueNotFound();
      const discards = await this.fill.dropUntouched(tx, locationId, queueId);
      const items = await tx.contentQueueItem.findMany({
        where: { queueId, locationId },
        select: { templatePostId: true },
      });
      await tx.post.updateMany({
        where: { id: { in: items.map((i) => i.templatePostId) }, locationId, isSeriesTemplate: true },
        data: { deletedAt: new Date() },
      });
      // Os itens saem antes da fila: na cascata única, o `SET NULL (queue_id)` dos posts reconfere a FK
      // do item já apagado no mesmo comando.
      await tx.contentQueueItem.deleteMany({ where: { queueId, locationId } });
      await tx.contentQueue.delete({ where: { id: queueId } });
      await this.audit.record(
        { action: 'queue.deleted', entity: 'queue', entityId: queueId, data: { items: items.length } },
        tx,
      );
      return discards;
    }, WRITE_TX);
    await this.dispatch.discard(discards);
  }

  // ------------------------------------------------------------------------------------------
  // Itens (FIL-02)
  // ------------------------------------------------------------------------------------------

  /**
   * FIL-02.1, FIL-02.2: copia o post (não apagado, não modelo) para um modelo oculto no fim da fila.
   * Com `removeSource`, o post precisa ser rascunho e é apagado na mesma transação.
   */
  async addItem(
    locationId: string,
    queueId: string,
    userId: string,
    input: QueueItemCreateInput,
  ): Promise<QueueItemSummary> {
    let itemId = '';
    const replanned = await this.write(locationId, queueId, async (tx) => {
      const count = await tx.contentQueueItem.count({ where: { queueId, locationId } });
      if (count >= QUEUE_ITEMS_MAX) throw queueItemLimitReached();
      const source = await tx.$queryRaw<{ id: string; native: boolean }[]>`
        SELECT id, native FROM posts
        WHERE id = ${input.fromPostId}::uuid AND location_id = ${locationId}::uuid AND deleted_at IS NULL
          AND NOT is_series_template
        FOR UPDATE`;
      if (source.length === 0) throw postNotFound();
      // HIS-02.7, HIS-02.5: o post importado da rede não vira item (a capa importada não entra em post novo).
      assertNotNative(source[0]!);
      const targets = await tx.$queryRaw<{ id: string; status: string }[]>`
        SELECT id, status::text AS status FROM post_targets WHERE post_id = ${input.fromPostId}::uuid FOR UPDATE`;
      if (input.removeSource && !targets.every((t) => t.status === 'DRAFT')) throw queueSourceNotDraft();

      const content = await readContent(tx, locationId, input.fromPostId);
      const templatePostId = await createFromContent(tx, locationId, content, {
        createdBy: userId,
        isSeriesTemplate: true,
      });
      await this.assertItemValid(tx, locationId, templatePostId);
      const last = await tx.contentQueueItem.aggregate({
        where: { queueId, locationId },
        _max: { position: true },
      });
      const item = await tx.contentQueueItem.create({
        data: {
          locationId,
          queueId,
          templatePostId,
          position: (last._max.position ?? -1) + 1,
          createdBy: userId,
        },
        select: { id: true },
      });
      itemId = item.id;
      if (input.removeSource) {
        await tx.post.update({ where: { id: input.fromPostId }, data: { deletedAt: new Date() } });
        await this.audit.record(
          {
            action: 'post.deleted',
            entity: 'post',
            entityId: input.fromPostId,
            data: { queueId, queueItemId: item.id, targets },
          },
          tx,
        );
      }
      await this.audit.record(
        {
          action: 'queue.item_added',
          entity: 'queue',
          entityId: queueId,
          data: { queueItemId: item.id, fromPostId: input.fromPostId, removeSource: input.removeSource },
        },
        tx,
      );
      return true;
    });
    await this.after(locationId, queueId, replanned, false);
    const queue = await this.prisma.db.contentQueue.findFirstOrThrow({
      where: { id: queueId, locationId },
      select: QUEUE_SELECT,
    });
    const [summary] = await this.prisma.tenantTransaction((tx) =>
      this.itemSummaries(tx, locationId, queue, [itemId]),
    );
    return summary!;
  }

  /** FIL-02.4: edita o conteúdo do modelo (com a versão dele) e replaneja. */
  async updateItem(
    locationId: string,
    queueId: string,
    itemId: string,
    userId: string,
    input: QueueItemUpdateInput,
  ): Promise<PostDetail> {
    const replanned = await this.write(locationId, queueId, async (tx) => {
      const item = await findItem(tx, locationId, queueId, itemId);
      const discards = await this.posts.updateWithin(tx, locationId, item.templatePostId, userId, input, {
        template: true,
      });
      await this.assertItemValid(tx, locationId, item.templatePostId);
      await this.audit.record(
        { action: 'queue.item_updated', entity: 'queue', entityId: queueId, data: { queueItemId: itemId } },
        tx,
      );
      return { discards };
    });
    await this.after(locationId, queueId, replanned, false);
    return this.getItem(locationId, queueId, itemId);
  }

  /**
   * CAT-03.3: categoria e tags do item valem para o modelo e para os posts do item que ainda vão
   * sair (rascunho, agendado ou retido). Não muda a versão do modelo nem o plano: os posts não
   * contam como mexidos (FIL-04.3) e nada é replanejado.
   */
  async setItemLabels(
    locationId: string,
    queueId: string,
    itemId: string,
    input: PostLabelsInput,
  ): Promise<PostLabels> {
    let labels: PostLabels | undefined;
    await this.write(locationId, queueId, async (tx) => {
      const item = await findItem(tx, locationId, queueId, itemId);
      await tx.$queryRaw`SELECT id FROM posts
        WHERE id = ${item.templatePostId}::uuid AND location_id = ${locationId}::uuid FOR NO KEY UPDATE`;
      const change = { categoryId: input.categoryId, tagIds: input.tagIds };
      const result = await writePostLabels(tx, locationId, item.templatePostId, change);
      // A trava segue a ordem por id, como as outras escritas em vários posts (sem deadlock).
      const upcoming = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM posts
        WHERE queue_item_id = ${itemId}::uuid AND location_id = ${locationId}::uuid
          AND deleted_at IS NULL AND NOT is_series_template
          AND status::text IN (${Prisma.join(UPCOMING)})
        ORDER BY id
        FOR NO KEY UPDATE`;
      let posts = 0;
      for (const { id } of upcoming) {
        if (await writePostLabels(tx, locationId, id, change, { categoryChecked: true })) posts += 1;
      }
      if (result || posts > 0) {
        await this.audit.record(
          {
            action: 'post.labels_changed',
            entity: 'post',
            entityId: item.templatePostId,
            data: {
              queueId,
              queueItemId: itemId,
              posts,
              ...(result && labelsAuditData(result.before, result.after)),
            },
          },
          tx,
        );
      }
      labels = await readPostLabels(tx, locationId, item.templatePostId);
      return false;
    });
    return labels!;
  }

  /** FIL-02.4: o modelo é apagado (lógico) e o item sai; os posts dele ficam sem item. */
  async removeItem(locationId: string, queueId: string, itemId: string): Promise<void> {
    const replanned = await this.write(locationId, queueId, async (tx) => {
      const item = await findItem(tx, locationId, queueId, itemId);
      await tx.contentQueueItem.delete({ where: { id: itemId } });
      await tx.post.updateMany({
        where: { id: item.templatePostId, locationId, isSeriesTemplate: true },
        data: { deletedAt: new Date() },
      });
      await this.audit.record(
        { action: 'queue.item_removed', entity: 'queue', entityId: queueId, data: { queueItemId: itemId } },
        tx,
      );
      return true;
    });
    await this.after(locationId, queueId, replanned, false);
  }

  /** FIL-02.4: a lista inteira e exata dos itens, na ordem nova. */
  async reorder(locationId: string, queueId: string, input: QueueOrderInput): Promise<QueueDetail> {
    const replanned = await this.write(locationId, queueId, async (tx) => {
      const items = await tx.contentQueueItem.findMany({
        where: { queueId, locationId },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
        select: { id: true },
      });
      const current = items.map((i) => i.id);
      const known = new Set(current);
      if (input.itemIds.length !== current.length || !input.itemIds.every((id) => known.has(id))) {
        throw validationError('A lista precisa ter exatamente os itens da fila', {
          issues: [{ path: 'itemIds', message: 'Itens diferentes dos da fila' }],
        });
      }
      if (input.itemIds.every((id, index) => id === current[index])) return false;
      for (const [position, id] of input.itemIds.entries()) {
        await tx.contentQueueItem.update({ where: { id }, data: { position } });
      }
      await this.audit.record(
        { action: 'queue.reordered', entity: 'queue', entityId: queueId, data: { items: current.length } },
        tx,
      );
      return true;
    });
    return this.after(locationId, queueId, replanned);
  }

  // ------------------------------------------------------------------------------------------
  // Apoio
  // ------------------------------------------------------------------------------------------

  /**
   * Uma escrita na fila: trava, roda `change` e, se ela mudou o plano (`true` ou `{ discards }`),
   * retira os posts intocados na mesma transação (FIL-04.3).
   */
  private async write(
    locationId: string,
    queueId: string,
    change: (
      tx: TenantTx,
      queue: NonNullable<Awaited<ReturnType<typeof lockQueue>>>,
    ) => Promise<boolean | { discards: PreparedToDiscard[] }>,
  ): Promise<Replanned | null> {
    return this.prisma.tenantTransaction(async (tx) => {
      const queue = await lockQueue(tx, locationId, queueId);
      if (!queue) throw queueNotFound();
      const outcome = await change(tx, queue);
      if (outcome === false) return null;
      const own = outcome === true ? [] : outcome.discards;
      const dropped = await this.fill.dropUntouched(tx, locationId, queueId);
      return { discards: [...own, ...dropped], fill: !queue.paused_at };
    }, WRITE_TX);
  }

  /** Depois do commit: descarta, preenche (fila ativa) e devolve o detalhe. */
  private async after(locationId: string, queueId: string, replanned: Replanned | null): Promise<QueueDetail>;
  private async after(
    locationId: string,
    queueId: string,
    replanned: Replanned | null,
    detail: false,
  ): Promise<void>;
  private async after(
    locationId: string,
    queueId: string,
    replanned: Replanned | null,
    detail = true,
  ): Promise<QueueDetail | void> {
    if (replanned) await this.fill.afterReplan(locationId, queueId, replanned.discards, replanned.fill);
    if (detail) return this.get(locationId, queueId);
  }

  /** FIL-02.3: regras das redes que não dependem do horário e ao menos uma conta conectada. */
  private async assertItemValid(tx: TenantTx, locationId: string, templatePostId: string): Promise<void> {
    const issues = await this.posts.contentIssues(tx, locationId, templatePostId);
    if (issues.length > 0) throw queueItemInvalid(issues);
    const connected = await tx.postTarget.count({
      where: {
        postId: templatePostId,
        locationId,
        status: { not: 'CANCELED' },
        account: { status: { not: 'DISCONNECTED' } },
      },
    });
    if (connected === 0) throw queueItemInvalid([], 'NO_CONNECTED_ACCOUNT');
  }

  /** Itens, próxima publicação e se há posts futuros de cada fila (FIL-01.2). */
  private async queueStats(
    tx: TenantTx,
    locationId: string,
    queueIds: string[],
  ): Promise<Map<string, { itemCount: number; nextAt: Date | null }>> {
    if (queueIds.length === 0) return new Map();
    const counts = await tx.contentQueueItem.groupBy({
      by: ['queueId'],
      where: { locationId, queueId: { in: queueIds } },
      _count: { _all: true },
    });
    const next = await tx.$queryRaw<{ queue_id: string; next_at: Date }[]>`
      SELECT queue_id, min(coalesce(scheduled_at, planned_at)) AS next_at
      FROM posts
      WHERE location_id = ${locationId}::uuid AND queue_id = ANY(${queueIds}::uuid[])
        AND deleted_at IS NULL AND NOT is_series_template
        AND status::text = ANY(${UPCOMING}::text[])
        AND coalesce(scheduled_at, planned_at) > now()
      GROUP BY queue_id`;
    const nextAt = new Map(next.map((row) => [row.queue_id, row.next_at]));
    const itemCount = new Map(counts.map((row) => [row.queueId, row._count._all]));
    return new Map(
      queueIds.map((id) => [id, { itemCount: itemCount.get(id) ?? 0, nextAt: nextAt.get(id) ?? null }]),
    );
  }

  /** FIL-02.5: os itens em ordem (ou só os pedidos), com miniatura, redes e usos. */
  private async itemSummaries(
    tx: TenantTx,
    locationId: string,
    queue: Pick<QueueRecord, 'id' | 'recycle'>,
    only?: string[],
  ): Promise<QueueItemSummary[]> {
    const items = await tx.contentQueueItem.findMany({
      where: { queueId: queue.id, locationId, ...(only && { id: { in: only } }) },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        position: true,
        createdAt: true,
        updatedAt: true,
        template: {
          select: {
            caption: true,
            media: {
              orderBy: { position: 'asc' },
              take: 1,
              select: { asset: { select: { kind: true, storageKey: true } } },
            },
            targets: { where: { status: { not: 'CANCELED' } }, select: { platform: true } },
          },
        },
      },
    });
    // Os mesmos usos do preenchimento (FIL-03.3): o apagado que já saiu conta; o último é o instante real.
    const usesOf = new Map<string, { count: number; last: Date }>();
    for (const { itemId, usedAt } of await itemUses(
      tx,
      locationId,
      items.map((i) => i.id),
    )) {
      const seen = usesOf.get(itemId);
      usesOf.set(itemId, {
        count: (seen?.count ?? 0) + 1,
        last: seen && seen.last > usedAt ? seen.last : usedAt,
      });
    }
    return items.map((item) => {
      const use = usesOf.get(item.id);
      const useCount = use?.count ?? 0;
      return {
        id: item.id,
        position: item.position,
        captionPreview: captionPreview(item.template.caption),
        thumbnail: thumbnailOf(item.template.media[0], this.env.MEDIA_PUBLIC_URL),
        platforms: platformsOf(item.template.targets),
        useCount,
        lastUsedAt: iso(use?.last ?? null),
        exhausted: !queue.recycle && useCount > 0,
        createdAt: item.createdAt.toISOString(),
        updatedAt: item.updatedAt.toISOString(),
      };
    });
  }
}

/** Item da fila da sub-conta, ou 404 `QUEUE_ITEM_NOT_FOUND`. */
async function findItem(tx: TenantTx, locationId: string, queueId: string, itemId: string) {
  const item = await tx.contentQueueItem.findFirst({
    where: { id: itemId, queueId, locationId },
    select: { templatePostId: true },
  });
  if (!item) throw queueItemNotFound();
  return item;
}

/** O índice único (`location_id`, `lower(name)`) vira `QUEUE_NAME_TAKEN` (FIL-01.3). */
async function nameTaken<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isUniqueViolation(error)) throw queueNameTaken();
    throw error;
  }
}

const PLATFORM_ORDER: SocialPlatform[] = ['INSTAGRAM', 'FACEBOOK', 'TIKTOK', 'YOUTUBE'];

/** Redes distintas, numa ordem fixa. */
function platformsOf(targets: { platform: SocialPlatform }[]): SocialPlatform[] {
  const present = new Set(targets.map((t) => t.platform));
  return PLATFORM_ORDER.filter((p) => present.has(p));
}

function toSummary(
  queue: QueueRecord,
  stats: { itemCount: number; nextAt: Date | null } | undefined,
): QueueSummary {
  const nextAt = stats?.nextAt ?? null;
  const state: QueueState = queue.pausedAt ? 'PAUSED' : nextAt ? 'ACTIVE' : 'NO_ITEMS_AVAILABLE';
  return {
    id: queue.id,
    name: queue.name,
    slots: toSlotInputs(queue.slots),
    recycle: queue.recycle,
    minRepeatDays: queue.minRepeatDays,
    prioritizeNew: queue.prioritizeNew,
    itemCount: stats?.itemCount ?? 0,
    nextAt: iso(nextAt),
    state,
    pausedAt: iso(queue.pausedAt),
    createdAt: queue.createdAt.toISOString(),
    updatedAt: queue.updatedAt.toISOString(),
  };
}
