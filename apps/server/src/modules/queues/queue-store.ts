import {
  minuteToTime,
  parseSlotOfWeek,
  QUEUE_LEAD_MINUTES,
  type QueueSlotInput,
  slotOfWeek,
  timeToMinute,
} from '@crmsociais/shared';
import type { TenantTx } from '../../prisma/app-prisma.service';

/** A fila como as transações de escrita e o preenchimento a leem. */
export interface QueueRow {
  id: string;
  slots: number[];
  recycle: boolean;
  min_repeat_days: number;
  prioritize_new: boolean;
  paused_at: Date | null;
}

export const LEAD_MS = QUEUE_LEAD_MINUTES * 60_000;

/**
 * Trava a fila da sub-conta (`FOR NO KEY UPDATE`: compatível com a FK dos posts e itens que apontam
 * para ela) ou devolve `undefined`. Toda escrita na fila, nos itens e cada horário do preenchimento
 * passam por aqui primeiro: a fila serializa quem a muda (FIL-NF2), e só depois vêm os posts.
 */
export async function lockQueue(
  tx: TenantTx,
  locationId: string,
  queueId: string,
): Promise<QueueRow | undefined> {
  const [queue] = await tx.$queryRaw<QueueRow[]>`
    SELECT id, slots, recycle, min_repeat_days::int AS min_repeat_days, prioritize_new, paused_at
    FROM content_queues
    WHERE id = ${queueId}::uuid AND location_id = ${locationId}::uuid
    FOR NO KEY UPDATE`;
  return queue;
}

/** Um uso de item da fila (FIL-03.3, FIL-02.5). */
export interface ItemUse {
  itemId: string;
  /** Horário da fila que o post ocupou (ordem do rodízio, FIL-03.2). */
  slotAt: Date | null;
  /**
   * Instante real do uso, para o intervalo mínimo: a primeira publicação de um destino; senão o
   * horário agendado (`scheduled_at`, que acompanha o post movido no calendário), o dia pretendido do
   * rascunho e, por último, o horário da fila.
   */
  usedAt: Date;
}

/**
 * Usos dos itens: os posts deles não apagados (planejados ou já enviados) e os apagados que já
 * saíram para alguma rede (enviado, publicado ou com falha). O post pulado que nunca saiu não conta.
 */
export async function itemUses(tx: TenantTx, locationId: string, itemIds: string[]): Promise<ItemUse[]> {
  if (itemIds.length === 0) return [];
  const rows = await tx.$queryRaw<{ item_id: string; slot_at: Date | null; used_at: Date }[]>`
    SELECT p.queue_item_id AS item_id, p.queue_slot_at AS slot_at,
      coalesce(
        (SELECT min(t.published_at) FROM post_targets t WHERE t.post_id = p.id),
        p.scheduled_at, p.planned_at, p.queue_slot_at, p.created_at
      ) AS used_at
    FROM posts p
    WHERE p.location_id = ${locationId}::uuid
      AND p.queue_item_id = ANY(${itemIds}::uuid[])
      AND NOT p.is_series_template
      AND (
        p.deleted_at IS NULL
        OR EXISTS (
          SELECT 1 FROM post_targets t
          WHERE t.post_id = p.id
            AND (
              t.published_at IS NOT NULL
              OR t.status IN ('PUBLISHING', 'RETRYING', 'PUBLISHED', 'FAILED')
            )
        )
      )`;
  return rows.map((row) => ({ itemId: row.item_id, slotAt: row.slot_at, usedAt: row.used_at }));
}

/** `{ weekday, time }` → minuto da semana local, sem repetição e em ordem. */
export const toSlotNumbers = (slots: QueueSlotInput[]) =>
  [...new Set(slots.map((s) => slotOfWeek(s.weekday, timeToMinute(s.time))))].sort((a, b) => a - b);

/** Minuto da semana → `{ weekday, time }`, em ordem de dia e hora. */
export const toSlotInputs = (slots: number[]): QueueSlotInput[] =>
  [...slots]
    .sort((a, b) => a - b)
    .map((slot) => {
      const { weekday, minuteOfDay } = parseSlotOfWeek(slot);
      return { weekday, time: minuteToTime(minuteOfDay) };
    });
