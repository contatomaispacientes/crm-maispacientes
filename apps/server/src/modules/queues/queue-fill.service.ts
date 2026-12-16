import {
  addDays,
  localDate,
  pickQueueItem,
  QUEUE_HORIZON_DAYS,
  type PostTargetStatus,
  queueSlots,
} from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { startOccurrenceApproval } from '../approvals/approval-store';
import { AuditService } from '../audit/audit.service';
import { DispatchService, type PreparedToDiscard } from '../posts/dispatch.service';
import {
  CANCELABLE_TARGETS,
  createScheduledOrDraft,
  dropUnsentPosts,
  isUniqueViolation,
} from '../posts/occurrences';
import { PostsService } from '../posts/posts.service';
import { createFromContent, readContent } from '../posts/series-store';
import { LEAD_MS, lockQueue } from './queue-store';

/** Transação de um horário: cria e agenda (as regras da rede contam o limite diário no banco). */
const SLOT_TX = { maxWait: 10_000, timeout: 15_000 };
const REPLAN_TX = { maxWait: 5_000, timeout: 60_000 };

/** A fila foi pausada ou apagada no meio do preenchimento: quem mudou replaneja. */
class StaleQueue extends Error {}

export interface FillResult {
  scheduled: number;
  drafts: number;
  empty: number;
}

/**
 * Preencher e replanejar uma fila (spec 11, seção 3.4). O RLS limita tudo à sub-conta; o
 * `locationId` nos filtros é a segunda barreira. Cada horário é uma transação curta que trava a fila
 * primeiro: dois preenchimentos ao mesmo tempo (api, worker) se revezam e releem os usos, e a
 * unicidade (`queue_id`, `queue_slot_at`) no banco impede dois posts no mesmo horário (FIL-NF2).
 */
@Injectable()
export class QueueFillService {
  private readonly logger = new Logger(QueueFillService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly posts: PostsService,
    private readonly dispatch: DispatchService,
    private readonly audit: AuditService,
  ) {}

  /**
   * FIL-03.1–03.7: os horários de agora + 15 min até hoje + 28 dias (no fuso da sub-conta) que ainda
   * não têm post (apagado ou não: o pulado fica reservado, FIL-03.8) viram posts com o item da vez.
   * Sem item para um horário, ele fica vazio (FIL-03.4). Fila pausada ou inexistente: nada.
   */
  async fill(locationId: string, queueId: string, now = new Date()): Promise<FillResult> {
    const result: FillResult = { scheduled: 0, drafts: 0, empty: 0 };
    const plan = await this.prisma.tenantTransaction(async (tx) => {
      const queue = await tx.contentQueue.findFirst({
        where: { id: queueId, locationId },
        select: { slots: true, pausedAt: true, _count: { select: { items: true } } },
      });
      if (!queue || queue.pausedAt) return undefined;
      const { timezone } = await tx.location.findFirstOrThrow({
        where: { id: locationId },
        select: { timezone: true },
      });
      const from = new Date(now.getTime() + LEAD_MS);
      const due = queueSlots(
        queue.slots,
        localDate(from, timezone),
        addDays(localDate(now, timezone), QUEUE_HORIZON_DAYS),
        timezone,
      ).filter((at) => at.getTime() > from.getTime());
      const taken = new Set(
        (
          await tx.post.findMany({
            where: { locationId, queueId, queueSlotAt: { in: due } },
            select: { queueSlotAt: true },
          })
        ).map((p) => p.queueSlotAt!.getTime()),
      );
      return { missing: due.filter((at) => !taken.has(at.getTime())), hasItems: queue._count.items > 0 };
    });
    if (!plan) return result;

    for (const at of plan.hasItems ? plan.missing : []) {
      const outcome = await this.fillSlot(locationId, queueId, at);
      if (outcome === 'STALE') return result;
      if (outcome === 'SCHEDULED') result.scheduled += 1;
      else if (outcome === 'DRAFT') result.drafts += 1;
      else if (outcome === 'EMPTY') result.empty += 1;
    }
    if (!plan.hasItems) result.empty = plan.missing.length;

    await this.prisma.tenantTransaction((tx) =>
      tx.contentQueue.updateMany({
        where: { id: queueId, locationId, pausedAt: null },
        data: { filledAt: now },
      }),
    );
    return result;
  }

  /** `fill` depois de uma mudança: falhar aqui não desfaz a mudança (a varredura completa). */
  async fillQuietly(locationId: string, queueId: string): Promise<void> {
    try {
      await this.fill(locationId, queueId);
    } catch (error) {
      this.logger.warn({ locationId, queueId, err: (error as Error).name }, 'preenchimento da fila falhou');
    }
  }

  /** `replan` inteiro, numa transação própria (FIL-04.3): retira os intocados e preenche de novo. */
  async replan(locationId: string, queueId: string): Promise<void> {
    const outcome = await this.prisma.tenantTransaction(async (tx) => {
      const queue = await lockQueue(tx, locationId, queueId);
      if (!queue) return undefined;
      return { discards: await this.dropUntouched(tx, locationId, queueId), paused: !!queue.paused_at };
    }, REPLAN_TX);
    if (!outcome) return;
    await this.afterReplan(locationId, queueId, outcome.discards, !outcome.paused);
  }

  /** Depois do commit da mudança: descarta os preparados e, se a fila segue ativa, preenche. */
  async afterReplan(
    locationId: string,
    queueId: string,
    discards: PreparedToDiscard[],
    fill: boolean,
  ): Promise<void> {
    await this.dispatch.discard(discards);
    if (fill) await this.fillQuietly(locationId, queueId);
  }

  /**
   * FIL-04.3, FIL-04.4, com a fila já travada por quem chama: apaga (lógico, cancelando os destinos
   * vivos) os posts da fila que ninguém mexeu, liberando o horário (`queue_slot_at = NULL`) para o
   * preenchimento. Intocado: horário a mais de 15 min, todos os destinos em `DRAFT`, `SCHEDULED` ou
   * `ON_HOLD`, versão 1, no instante do horário e sem ação de aprovação de pessoa ou do cliente.
   */
  async dropUntouched(
    tx: TenantTx,
    locationId: string,
    queueId: string,
    now = new Date(),
  ): Promise<PreparedToDiscard[]> {
    const candidates = await tx.post.findMany({
      where: {
        locationId,
        queueId,
        isSeriesTemplate: false,
        deletedAt: null,
        queueSlotAt: { gt: new Date(now.getTime() + LEAD_MS) },
      },
      select: { id: true },
    });
    const { discards } = await dropUnsentPosts(
      tx,
      { audit: this.audit, dispatch: this.dispatch },
      locationId,
      candidates.map((c) => c.id),
      {
        keep: (postId, targets) => this.touched(tx, locationId, postId, targets),
        clear: { queueSlotAt: null },
        auditData: { queueId, replanned: true },
        now,
      },
    );
    return discards;
  }

  /** Com o post travado: alguém mexeu nele (ou ele saiu), e ele fica no horário. */
  private async touched(
    tx: TenantTx,
    locationId: string,
    postId: string,
    targets: { status: PostTargetStatus }[],
  ): Promise<boolean> {
    if (targets.length === 0 || !targets.every((t) => CANCELABLE_TARGETS.includes(t.status))) return true;
    const post = await tx.post.findFirstOrThrow({
      where: { id: postId, locationId },
      select: { version: true, queueSlotAt: true, scheduledAt: true, plannedAt: true },
    });
    if (post.version !== 1) return true;
    // Arrastado no calendário: o agendamento não muda a versão, só o horário.
    const at = post.scheduledAt ?? post.plannedAt;
    if (at?.getTime() !== post.queueSlotAt?.getTime()) return true;
    const decided = await tx.postApprovalEvent.count({
      where: { postId, locationId, OR: [{ userId: { not: null } }, { linkId: { not: null } }] },
    });
    return decided > 0;
  }

  /**
   * Um horário: com a fila travada, confere que ele segue livre, relê itens e usos, escolhe o item
   * (FIL-03.2, FIL-03.3) e cria o post a partir do modelo, agendado no instante; erro de domínio no
   * agendamento vira rascunho com o dia planejado (FIL-03.5).
   */
  private async fillSlot(
    locationId: string,
    queueId: string,
    at: Date,
  ): Promise<'SCHEDULED' | 'DRAFT' | 'EMPTY' | 'EXISTS' | 'STALE'> {
    let exists = false;
    const create = async (tx: TenantTx) => {
      const queue = await lockQueue(tx, locationId, queueId);
      if (!queue || queue.paused_at) throw new StaleQueue();
      const taken = await tx.post.findFirst({
        where: { locationId, queueId, queueSlotAt: at },
        select: { id: true },
      });
      if (taken) {
        exists = true;
        return null;
      }
      const items = await tx.contentQueueItem.findMany({
        where: { queueId, locationId },
        select: { id: true, position: true, createdAt: true, templatePostId: true, createdBy: true },
      });
      const uses = await tx.post.findMany({
        where: {
          locationId,
          queueItemId: { in: items.map((i) => i.id) },
          deletedAt: null,
          isSeriesTemplate: false,
          queueSlotAt: { not: null },
        },
        select: { queueItemId: true, queueSlotAt: true },
      });
      const usesByItem = new Map<string, Date[]>();
      let previous: { itemId: string; at: number } | null = null;
      for (const use of uses) {
        const itemId = use.queueItemId!;
        const slotAt = use.queueSlotAt!;
        usesByItem.set(itemId, [...(usesByItem.get(itemId) ?? []), slotAt]);
        if (slotAt.getTime() < at.getTime() && (!previous || slotAt.getTime() > previous.at)) {
          previous = { itemId, at: slotAt.getTime() };
        }
      }
      const itemId = pickQueueItem({
        items,
        uses: usesByItem,
        slotAt: at,
        previousItemId: previous?.itemId ?? null,
        recycle: queue.recycle,
        minRepeatDays: queue.min_repeat_days,
        prioritizeNew: queue.prioritize_new,
      });
      if (!itemId) return null;
      const item = items.find((i) => i.id === itemId)!;
      const content = await readContent(tx, locationId, item.templatePostId);
      const id = await createFromContent(tx, locationId, content, {
        createdBy: item.createdBy,
        plannedAt: at,
        queue: { queueId, queueItemId: item.id, slotAt: at },
      });
      await this.audit.record(
        {
          action: 'post.created',
          entity: 'post',
          entityId: id,
          data: { queueId, queueItemId: item.id, slotAt: at.toISOString(), targets: content.targets.length },
          system: true,
        },
        tx,
      );
      // FIL-03.7: com aprovação exigida, nasce na primeira etapa do modo, como a ocorrência de série.
      await startOccurrenceApproval(tx, this.audit, locationId, id);
      return { id, at };
    };
    try {
      const outcome = await createScheduledOrDraft(this.prisma, this.posts, locationId, create, SLOT_TX);
      if (outcome !== 'NONE') return outcome;
      return exists ? 'EXISTS' : 'EMPTY';
    } catch (error) {
      // FIL-NF2: outro preenchimento criou este horário antes.
      if (isUniqueViolation(error)) return 'EXISTS';
      if (error instanceof StaleQueue) return 'STALE';
      throw error;
    }
  }
}
