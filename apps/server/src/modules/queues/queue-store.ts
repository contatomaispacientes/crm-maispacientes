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
