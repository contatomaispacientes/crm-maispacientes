/** Contratos das notificações (spec 09, seção 3.2). */
import { ALERT_LIMITS, GOAL_METRICS } from '../goals.js';
import {
  NOTIFICATION_EXCERPT_MAX,
  NOTIFICATION_GROUPS,
  NOTIFICATION_KINDS,
  type NotificationData,
  type NotificationGroup,
  type NotificationKind,
} from '../notifications.js';
import { z } from '../zod.js';

export const NotificationKindEnum = z.enum(NOTIFICATION_KINDS);
export const NotificationGroupEnum = z.enum(NOTIFICATION_GROUPS);

// ---------------------------------------------------------------------------------------------
// `data` por tipo (NOT-05.4): só ids, nomes de exibição, trecho e números
// ---------------------------------------------------------------------------------------------

const EMAIL_LIKE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const NO_EMAIL = { error: 'Não pode conter e-mail' };

/** Texto exibido: sem byte nulo e sem nada com cara de e-mail. */
const displayText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !value.includes('\u0000'), { error: 'Contém um caractere inválido' })
    .refine((value) => !EMAIL_LIKE.test(value), NO_EMAIL);

const Id = z.uuid();
const DisplayName = displayText(200);
const Excerpt = displayText(NOTIFICATION_EXCERPT_MAX).nullable();
const Count = z.number().int().min(0).max(1_000_000);
const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
/** Taxa de engajamento em percentual; pode passar de 100 (engajamento maior que o alcance). */
const RatePct = z.number().min(0).max(100_000);
/** Valor de meta ou atual: o crescimento de seguidores pode ser negativo. */
const GoalValue = z.number().min(-1_000_000_000).max(1_000_000_000);

export const NotificationDataSchemas = {
  APPROVAL_REQUESTED: z.strictObject({ postId: Id, actorName: DisplayName }),
  APPROVAL_APPROVED: z.strictObject({ postId: Id, actorName: DisplayName }),
  APPROVAL_CHANGES_REQUESTED: z.strictObject({ postId: Id, actorName: DisplayName, excerpt: Excerpt }),
  CLIENT_APPROVED: z.strictObject({ postId: Id, linkId: Id, clientName: DisplayName.nullable() }),
  CLIENT_CHANGES_REQUESTED: z.strictObject({
    postId: Id,
    linkId: Id,
    clientName: DisplayName.nullable(),
    excerpt: Excerpt,
  }),
  APPROVAL_HELD: z.strictObject({ postId: Id, targetId: Id }),
  POST_FAILED: z.strictObject({ postId: Id, targetId: Id, accountName: DisplayName }),
  ACCOUNT_NEEDS_REAUTH: z.strictObject({ accountId: Id, accountName: DisplayName }),
  ACCOUNT_EXPIRING: z.strictObject({ accountId: Id, accountName: DisplayName, days: Count }),
  INVITE_ACCOUNTS_CONNECTED: z.strictObject({ inviteId: Id, count: Count }),
  REPORT_FAILED: z.strictObject({ deliveryId: Id, month: Month }),
  NO_POSTS_SCHEDULED: z.strictObject({
    days: z.number().int().min(ALERT_LIMITS.noPostsDays.min).max(ALERT_LIMITS.noPostsDays.max),
  }),
  ENGAGEMENT_DROP: z.strictObject({
    month: Month,
    previousRate: RatePct,
    rate: RatePct,
    dropPct: z.number().min(0).max(100),
  }),
  GOALS_BEHIND: z.strictObject({
    month: Month,
    goals: z
      .array(z.strictObject({ metric: z.enum(GOAL_METRICS), current: GoalValue, target: GoalValue }))
      .min(1)
      .max(GOAL_METRICS.length),
  }),
} as const satisfies { [K in NotificationKind]: z.ZodType<NotificationData<K>> };

/** Confere o `data` de um tipo antes de gravar; lança `ZodError` se fugir do contrato. */
export function parseNotificationData<K extends NotificationKind>(
  kind: K,
  data: unknown,
): NotificationData<K> {
  return (NotificationDataSchemas[kind] as unknown as z.ZodType<NotificationData<K>>).parse(data);
}

// ---------------------------------------------------------------------------------------------
// Rotas de `/me` (seção 3.4)
// ---------------------------------------------------------------------------------------------

export const NOTIFICATION_PAGE_SIZE = Object.freeze({ min: 1, max: 50, default: 20 });

/** Cursor opaco devolvido em `nextCursor` (o formato é da api). */
export const NotificationCursor = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9_-]+$/);

/** `GET /me/notifications?cursor&limit&unread`. */
export const NotificationListQuery = z.strictObject({
  cursor: NotificationCursor.optional(),
  limit: z.coerce
    .number()
    .int()
    .min(NOTIFICATION_PAGE_SIZE.min)
    .max(NOTIFICATION_PAGE_SIZE.max)
    .default(NOTIFICATION_PAGE_SIZE.default),
  /** Na query string chega como texto: só `true` ou `false`. */
  unread: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
});
export type NotificationListQueryInput = z.input<typeof NotificationListQuery>;
export type NotificationListQueryParsed = z.output<typeof NotificationListQuery>;

/** Uma notificação na lista; `data` segue o `kind` (união discriminada). */
export type NotificationDto = {
  [K in NotificationKind]: {
    id: string;
    kind: K;
    locationId: string;
    locationName: string;
    data: NotificationData<K>;
    /** ISO 8601; nulo = não lida. */
    readAt: string | null;
    createdAt: string;
  };
}[NotificationKind];

export interface NotificationListResponse {
  items: NotificationDto[];
  nextCursor: string | null;
}

export interface UnreadCountResponse {
  count: number;
}

const hasNoRepeats = (values: readonly string[]) => new Set(values).size === values.length;

/** `PUT /me/notification-preferences` (NOT-04.1): grupos com o e-mail desligado, sem repetição. */
export const NotificationPreferencesBody = z.strictObject({
  emailDisabled: z
    .array(NotificationGroupEnum)
    .max(NOTIFICATION_GROUPS.length)
    .refine(hasNoRepeats, { error: 'Grupo repetido' }),
});
export type NotificationPreferencesBodyInput = z.infer<typeof NotificationPreferencesBody>;

export interface NotificationPreferencesDto {
  emailDisabled: NotificationGroup[];
}
