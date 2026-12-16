/** Filas evergreen (spec 11): horários semanais, escolha do item da vez e mensagens pt-BR. */
import { addDays, fromZonedParts } from './date.js';
import { isoWeekdayOfDate } from './recurrence.js';

/** Minutos de uma semana: os horários vão de 0 (segunda 00:00) a 10079 (domingo 23:59). */
export const MINUTES_PER_WEEK = 7 * 1440;
/** Horários por semana de uma fila (FIL-01.1). */
export const QUEUE_SLOTS_MIN = 1;
export const QUEUE_SLOTS_MAX = 28;
/** Intervalo mínimo entre repetições do mesmo item, em dias (FIL-01.1). */
export const QUEUE_MIN_REPEAT_DAYS_MIN = 7;
export const QUEUE_MIN_REPEAT_DAYS_MAX = 365;
export const QUEUE_MIN_REPEAT_DAYS_DEFAULT = 30;
/** Tamanho do nome da fila (FIL-01.1). */
export const QUEUE_NAME_MAX = 60;
/** Filas por sub-conta (FIL-01.3) e itens por fila (FIL-02.6). */
export const QUEUES_PER_LOCATION_MAX = 20;
export const QUEUE_ITEMS_MAX = 200;
/** Horizonte preenchido, em dias (4 semanas, FIL-03.1). */
export const QUEUE_HORIZON_DAYS = 28;
/** O primeiro horário preenchido fica este tanto de minutos depois de agora (FIL-03.1, FIL-04.3). */
export const QUEUE_LEAD_MINUTES = 15;

const DAY_MS = 86_400_000;
/** Folga do intervalo mínimo entre usos do mesmo item (horário de verão, atraso da publicação). */
export const QUEUE_REPEAT_SLACK_MS = 60 * 60_000;

/** Minuto da semana local: `(dia ISO − 1) × 1440 + minuto do dia` (seção 3.2). */
export function slotOfWeek(weekday: number, minuteOfDay: number): number {
  if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) throw new RangeError('weekday');
  if (!Number.isInteger(minuteOfDay) || minuteOfDay < 0 || minuteOfDay > 1439) {
    throw new RangeError('minuteOfDay');
  }
  return (weekday - 1) * 1440 + minuteOfDay;
}

/** Inverso de `slotOfWeek`: dia ISO (1 = segunda … 7 = domingo) e minuto do dia. */
export function parseSlotOfWeek(slot: number): { weekday: number; minuteOfDay: number } {
  if (!Number.isInteger(slot) || slot < 0 || slot >= MINUTES_PER_WEEK) throw new RangeError('slot');
  return { weekday: Math.floor(slot / 1440) + 1, minuteOfDay: slot % 1440 };
}

/** `HH:MM` do minuto do dia. */
export function minuteToTime(minuteOfDay: number): string {
  return `${String(Math.floor(minuteOfDay / 60)).padStart(2, '0')}:${String(minuteOfDay % 60).padStart(2, '0')}`;
}

/** Minuto do dia de `HH:MM` (já validado pelo schema). */
export function timeToMinute(time: string): number {
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  return hour * 60 + minute;
}

/**
 * Instantes UTC de cada horário semanal com dia local em `[fromDate, toDate]` (inclusivos), em
 * ordem (FIL-03.1, FIL-03.6). O horário de parede vem de `fromZonedParts`: uma hora local que não
 * existe (início do horário de verão) avança para o primeiro minuto válido, como na recorrência.
 * Dois horários que caem no mesmo instante por isso viram um só.
 */
export function queueSlots(
  slots: readonly number[],
  fromDate: string,
  toDate: string,
  timeZone: string,
): Date[] {
  const byWeekday = new Map<number, number[]>();
  for (const slot of slots) {
    const { weekday, minuteOfDay } = parseSlotOfWeek(slot);
    byWeekday.set(weekday, [...(byWeekday.get(weekday) ?? []), minuteOfDay]);
  }
  const instants = new Map<number, Date>();
  for (let date = fromDate; date <= toDate; date = addDays(date, 1)) {
    const minutes = byWeekday.get(isoWeekdayOfDate(date));
    if (!minutes) continue;
    const [year, month, day] = date.split('-').map(Number) as [number, number, number];
    for (const minuteOfDay of minutes) {
      const at = fromZonedParts(
        { year, month, day, hour: Math.floor(minuteOfDay / 60), minute: minuteOfDay % 60 },
        timeZone,
      );
      instants.set(at.getTime(), at);
    }
  }
  return [...instants.values()].sort((a, b) => a.getTime() - b.getTime());
}

export interface QueuePickItem {
  id: string;
  position: number;
  createdAt: Date;
}

export interface QueuePickInput {
  items: readonly QueuePickItem[];
  /**
   * Instantes de uso de cada item: posts não apagados dele (planejados ou já enviados) e apagados que
   * já saíram, pelo instante real (publicação, horário agendado, dia pretendido ou horário da fila).
   */
  uses: ReadonlyMap<string, readonly Date[]>;
  slotAt: Date;
  /** Item do último horário preenchido antes deste; `null` = começa do início da ordem. */
  previousItemId: string | null;
  recycle: boolean;
  minRepeatDays: number;
  prioritizeNew: boolean;
}

/**
 * Item da vez de um horário (FIL-03.2, FIL-03.3), ou `null` se nenhum pode ocupá-lo (FIL-03.4).
 * Elegível: nenhum uso a menos de `minRepeatDays` (menos 1 h de folga) de `slotAt` (antes ou depois) e, sem `recycle`,
 * nunca usado. Com `prioritizeNew`, o nunca usado criado mais recentemente; senão (ou se não
 * houver) o primeiro elegível na ordem de `position` depois de `previousItemId`, em ciclo.
 */
export function pickQueueItem(input: QueuePickInput): string | null {
  // Folga de 1 h: na semana do horário de verão, o mesmo horário local fica a 7 dias menos 1 h do
  // anterior, e o uso conta pelo instante real (publicação), alguns segundos depois do horário.
  const windowMs = input.minRepeatDays * DAY_MS - QUEUE_REPEAT_SLACK_MS;
  const slotMs = input.slotAt.getTime();
  const usesOf = (id: string) => input.uses.get(id) ?? [];
  const eligible = (item: QueuePickItem) => {
    const uses = usesOf(item.id);
    if (!input.recycle && uses.length > 0) return false;
    return uses.every((use) => Math.abs(use.getTime() - slotMs) >= windowMs);
  };

  if (input.prioritizeNew) {
    const fresh = input.items
      .filter((item) => usesOf(item.id).length === 0 && eligible(item))
      .sort(
        (a, b) =>
          b.createdAt.getTime() - a.createdAt.getTime() ||
          b.position - a.position ||
          a.id.localeCompare(b.id),
      );
    if (fresh[0]) return fresh[0].id;
  }

  const ordered = [...input.items].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const previous =
    input.previousItemId === null ? -1 : ordered.findIndex((item) => item.id === input.previousItemId);
  for (let step = 1; step <= ordered.length; step += 1) {
    const item = ordered[(previous + step) % ordered.length]!;
    if (eligible(item)) return item.id;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Situação, estados do plano e erros (seções 3.3 e 3.5)
// ---------------------------------------------------------------------------------------------

/** Situação da fila na lista (FIL-01.2). */
export const QUEUE_STATES = ['ACTIVE', 'PAUSED', 'NO_ITEMS_AVAILABLE'] as const;
export type QueueState = (typeof QUEUE_STATES)[number];
export const QUEUE_STATE_LABELS: Readonly<Record<QueueState, string>> = Object.freeze({
  ACTIVE: 'Ativa',
  PAUSED: 'Pausada',
  NO_ITEMS_AVAILABLE: 'Sem itens disponíveis',
});

/** Estado de um horário na visão de 4 semanas (FIL-04.1). */
export const QUEUE_PLAN_SLOT_STATES = ['FILLED', 'SKIPPED', 'EMPTY'] as const;
export type QueuePlanSlotState = (typeof QUEUE_PLAN_SLOT_STATES)[number];
export const QUEUE_PLAN_SLOT_LABELS: Readonly<Record<QueuePlanSlotState, string>> = Object.freeze({
  FILLED: 'Preenchido',
  SKIPPED: 'Pulado',
  EMPTY: 'Vazio: nenhum item disponível',
});

/** Erros de domínio novos das rotas de filas (seção 3.5). */
export const QUEUE_ERROR_CODES = Object.freeze([
  'QUEUE_NOT_FOUND',
  'QUEUE_ITEM_NOT_FOUND',
  'QUEUE_NAME_TAKEN',
  'QUEUE_LIMIT_REACHED',
  'QUEUE_ITEM_LIMIT_REACHED',
  'QUEUE_SOURCE_NOT_DRAFT',
  'QUEUE_ITEM_INVALID',
] as const);
export type QueueErrorCode = (typeof QUEUE_ERROR_CODES)[number];

export const QUEUE_ERROR_MESSAGES: Readonly<Record<QueueErrorCode, string>> = Object.freeze({
  QUEUE_NOT_FOUND: 'Não encontramos esta fila. Ela pode ter sido apagada.',
  QUEUE_ITEM_NOT_FOUND: 'Não encontramos este item da fila. Ele pode ter sido removido.',
  QUEUE_NAME_TAKEN: 'Já existe uma fila com este nome nesta sub-conta.',
  QUEUE_LIMIT_REACHED: `Esta sub-conta já tem ${QUEUES_PER_LOCATION_MAX} filas, o máximo permitido.`,
  QUEUE_ITEM_LIMIT_REACHED: `Esta fila já tem ${QUEUE_ITEMS_MAX} itens, o máximo permitido.`,
  QUEUE_SOURCE_NOT_DRAFT: 'Só dá para mover para a fila um post que ainda é rascunho.',
  QUEUE_ITEM_INVALID: 'O conteúdo não atende às regras de alguma rede. Confira os avisos.',
});

/** "5 publicações por semana" (seção 3.6). */
export function describeQueueFrequency(slotCount: number): string {
  return `${slotCount} ${slotCount === 1 ? 'publicação' : 'publicações'} por semana`;
}
