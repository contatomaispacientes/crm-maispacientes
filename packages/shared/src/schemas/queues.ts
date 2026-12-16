/** Contratos das filas evergreen (spec 11, seção 3.3). */
import {
  QUEUE_ITEMS_MAX,
  QUEUE_MIN_REPEAT_DAYS_DEFAULT,
  QUEUE_MIN_REPEAT_DAYS_MAX,
  QUEUE_MIN_REPEAT_DAYS_MIN,
  QUEUE_NAME_MAX,
  QUEUE_SLOTS_MAX,
  QUEUE_SLOTS_MIN,
  type QueuePlanSlotState,
  type QueueState,
} from '../queues.js';
import type { PostStatus } from '../posts.js';
import type { SocialPlatform } from '../social.js';
import { z } from '../zod.js';
import { EMPTY_UPDATE_ERROR, hasSomeValue, safeText, UuidSchema } from './common.js';
import { type PostThumbnail, UpdatePostBody } from './posts.js';

const NO_REPEATS_ERROR = { error: 'Há itens repetidos' };

/** Um horário semanal: dia ISO (1 = segunda … 7 = domingo) e hora local `HH:MM`. */
export const QueueSlot = z.strictObject({
  weekday: z.number().int().min(1).max(7),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: 'Use o formato HH:MM' }),
});
export type QueueSlotInput = z.infer<typeof QueueSlot>;

const QueueSlots = z
  .array(QueueSlot)
  .min(QUEUE_SLOTS_MIN)
  .max(QUEUE_SLOTS_MAX)
  .refine(
    (slots) => new Set(slots.map((slot) => `${slot.weekday}-${slot.time}`)).size === slots.length,
    NO_REPEATS_ERROR,
  );

const settingsShape = {
  name: safeText(1, QUEUE_NAME_MAX),
  slots: QueueSlots,
  recycle: z.boolean(),
  minRepeatDays: z.number().int().min(QUEUE_MIN_REPEAT_DAYS_MIN).max(QUEUE_MIN_REPEAT_DAYS_MAX),
  prioritizeNew: z.boolean(),
};

/** `POST queues` (FIL-01.1): reciclar, intervalo e priorizar novos têm padrão. */
export const QueueSettingsBody = z.strictObject({
  ...settingsShape,
  recycle: settingsShape.recycle.default(true),
  minRepeatDays: settingsShape.minRepeatDays.default(QUEUE_MIN_REPEAT_DAYS_DEFAULT),
  prioritizeNew: settingsShape.prioritizeNew.default(true),
});
export type QueueSettingsInput = z.infer<typeof QueueSettingsBody>;

/** `PATCH queues/:queueId`: os mesmos campos, só os que mudam (ao menos um). */
export const QueueSettingsUpdateBody = z
  .strictObject({
    name: settingsShape.name.optional(),
    slots: settingsShape.slots.optional(),
    recycle: settingsShape.recycle.optional(),
    minRepeatDays: settingsShape.minRepeatDays.optional(),
    prioritizeNew: settingsShape.prioritizeNew.optional(),
  })
  .refine(hasSomeValue, EMPTY_UPDATE_ERROR);
export type QueueSettingsUpdateInput = z.infer<typeof QueueSettingsUpdateBody>;

/** `POST queues/:queueId/items` (FIL-02.1, FIL-02.2): copia o post para um item no fim da fila. */
export const QueueItemCreateBody = z.strictObject({
  fromPostId: UuidSchema,
  /** "Adicionar à fila" do composer apaga o rascunho de origem; "Reaproveitar" não mexe nele. */
  removeSource: z.boolean().default(false),
});
export type QueueItemCreateInput = z.infer<typeof QueueItemCreateBody>;

/** `PUT queues/:queueId/items/:itemId` (FIL-02.4): o conteúdo do `PATCH` de post e a versão do modelo. */
export const QueueItemUpdateBody = UpdatePostBody.omit({ plannedAt: true });
export type QueueItemUpdateInput = z.infer<typeof QueueItemUpdateBody>;

/** `PUT queues/:queueId/items/order` (FIL-02.4): a lista inteira da fila, sem repetição. */
export const QueueOrderBody = z.strictObject({
  itemIds: z
    .array(UuidSchema)
    .min(1)
    .max(QUEUE_ITEMS_MAX)
    .refine((ids) => new Set(ids).size === ids.length, NO_REPEATS_ERROR),
});
export type QueueOrderInput = z.infer<typeof QueueOrderBody>;

/** Linha da lista de filas (FIL-01.2). */
export interface QueueSummary {
  id: string;
  name: string;
  /** Em ordem de dia da semana e hora. */
  slots: QueueSlotInput[];
  recycle: boolean;
  minRepeatDays: number;
  prioritizeNew: boolean;
  itemCount: number;
  /** Próximo post da fila ainda não enviado; `null` sem nenhum. */
  nextAt: string | null;
  state: QueueState;
  pausedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Item da fila (FIL-02.5). */
export interface QueueItemSummary {
  id: string;
  position: number;
  /** Primeiros 140 caracteres da legenda. */
  captionPreview: string;
  thumbnail: PostThumbnail | null;
  platforms: SocialPlatform[];
  /** Posts criados com este item: os não apagados (planejados ou já enviados) e os apagados que já saíram. */
  useCount: number;
  /** Instante real do último uso: publicação, senão horário agendado, dia pretendido ou horário da fila. */
  lastUsedAt: string | null;
  /** A fila não recicla e o item já foi usado. */
  exhausted: boolean;
  createdAt: string;
  updatedAt: string;
}

/** `GET queues/:queueId`: a configuração e os itens em ordem. */
export interface QueueDetail extends QueueSummary {
  items: QueueItemSummary[];
}

export interface QueuePlanSlot {
  at: string;
  state: QueuePlanSlotState;
  /** Só em `FILLED`. */
  post?: { id: string; excerpt: string; platforms: SocialPlatform[]; status: PostStatus };
}

/** `GET queues/:queueId/plan` (FIL-04.1): as próximas 4 semanas, semana a semana. */
export interface QueuePlanResponse {
  timezone: string;
  weeks: { start: string; slots: QueuePlanSlot[] }[];
}
