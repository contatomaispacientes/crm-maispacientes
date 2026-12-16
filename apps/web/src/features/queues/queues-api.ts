import type {
  PostDetail,
  QueueDetail,
  QueueItemCreateInput,
  QueueItemSummary,
  QueueItemUpdateInput,
  QueuePlanResponse,
  QueueSettingsInput,
  QueueSettingsUpdateInput,
  QueueSummary,
} from '@crmsociais/shared';
import { del, get, patch, post, put } from '@/lib/api';

const enc = encodeURIComponent;
const queues = (locationId: string) => `/locations/${enc(locationId)}/queues`;
const queue = (locationId: string, queueId: string) => `${queues(locationId)}/${enc(queueId)}`;
const item = (locationId: string, queueId: string, itemId: string) =>
  `${queue(locationId, queueId)}/items/${enc(itemId)}`;

/** Chamadas das filas evergreen (spec 11, seção 3.5). */
export const queuesApi = {
  list: (locationId: string, signal?: AbortSignal) =>
    get<{ items: QueueSummary[] }>(queues(locationId), undefined, signal),
  create: (locationId: string, input: QueueSettingsInput) => post<QueueDetail>(queues(locationId), input),
  get: (locationId: string, queueId: string, signal?: AbortSignal) =>
    get<QueueDetail>(queue(locationId, queueId), undefined, signal),
  update: (locationId: string, queueId: string, input: QueueSettingsUpdateInput) =>
    patch<QueueDetail>(queue(locationId, queueId), input),
  remove: (locationId: string, queueId: string) => del(queue(locationId, queueId)),
  pause: (locationId: string, queueId: string) => post<QueueDetail>(`${queue(locationId, queueId)}/pause`),
  resume: (locationId: string, queueId: string) => post<QueueDetail>(`${queue(locationId, queueId)}/resume`),
  plan: (locationId: string, queueId: string, signal?: AbortSignal) =>
    get<QueuePlanResponse>(`${queue(locationId, queueId)}/plan`, undefined, signal),
  addItem: (locationId: string, queueId: string, input: QueueItemCreateInput) =>
    post<QueueItemSummary>(`${queue(locationId, queueId)}/items`, input),
  getItem: (locationId: string, queueId: string, itemId: string, signal?: AbortSignal) =>
    get<PostDetail>(item(locationId, queueId, itemId), undefined, signal),
  updateItem: (locationId: string, queueId: string, itemId: string, input: QueueItemUpdateInput) =>
    put<PostDetail>(item(locationId, queueId, itemId), input),
  removeItem: (locationId: string, queueId: string, itemId: string) => del(item(locationId, queueId, itemId)),
  reorder: (locationId: string, queueId: string, itemIds: string[]) =>
    put<QueueDetail>(`${queue(locationId, queueId)}/items/order`, { itemIds }),
};

export const queuesKeys = {
  all: (locationId: string) => ['queues', locationId] as const,
  list: (locationId: string) => ['queues', locationId, 'list'] as const,
  detail: (locationId: string, queueId: string) => ['queues', locationId, queueId] as const,
  plan: (locationId: string, queueId: string) => ['queues', locationId, queueId, 'plan'] as const,
  item: (locationId: string, queueId: string, itemId: string) =>
    ['queues', locationId, queueId, 'item', itemId] as const,
};
