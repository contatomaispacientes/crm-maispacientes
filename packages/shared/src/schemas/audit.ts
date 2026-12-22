import { z } from '../zod.js';
import { paginationShape, UuidSchema } from './common.js';

/** O que a auditoria registra (design, Regra 11). */
export const AUDIT_ACTIONS = [
  'auth.login',
  'auth.login_failed',
  'auth.logout',
  'auth.refresh_reuse',
  'auth.totp_enabled',
  'auth.totp_disabled',
  'auth.totp_reset',
  'location.created',
  'location.updated',
  'location.archived',
  'location.unarchived',
  'user.invited',
  'user.invite_resent',
  'user.invite_accepted',
  'user.updated',
  'user.deactivated',
  'user.activated',
  'member.upserted',
  'member.removed',
  'asset.uploaded',
  'asset.deleted',
  'social_account.connected',
  'social_account.reconnected',
  'social_account.disconnected',
  'social_account.needs_reauth',
  'connect_invite.created',
  'connect_invite.revoked',
  'connect_invite.used',
  'post.created',
  'post.updated',
  'post.scheduled',
  'post.rescheduled',
  'post.canceled',
  'post.deleted',
  'post.bulk_action',
  'post_target.published',
  'post_target.failed',
  'post_target.retrying',
  'post_target.held',
  'post_target.released',
  'post_target.retried',
  'post_target.overdue_resolved',
  'post_comment.published',
  'post_comment.failed',
  'report.settings_updated',
  'report.sent',
  'report.failed',
  // Spec 08 (seção 3.7).
  'post.approval_submitted',
  'post.approval_approved',
  'post.approval_changes_requested',
  'post.approval_sent_to_client',
  'post.approval_client_approved',
  'post.approval_client_changes_requested',
  'post.approval_reset',
  'location.approval_mode_changed',
  'approval_link.created',
  'approval_link.revoked',
  // Spec 09 (seção 3.6).
  'user.notification_preferences_updated',
  // Spec 11 (seção 3.5).
  'queue.created',
  'queue.updated',
  'queue.paused',
  'queue.resumed',
  'queue.deleted',
  'queue.item_added',
  'queue.item_updated',
  'queue.item_removed',
  'queue.reordered',
  // Spec 12 (seção 3.3).
  'category.created',
  'category.updated',
  'category.archived',
  'category.unarchived',
  'category.deleted',
  'tag.created',
  'tag.renamed',
  'tag.deleted',
  'post.labels_changed',
  // Spec 13 (seção 3.3).
  'goals.updated',
  // Spec 14 (seção 3.2).
  'mcp.authorized',
  'mcp.revoked',
  'mcp.token_reuse_detected',
  // Spec 15 (HIS-01): importação do histórico das redes.
  'history_import.started',
  'history_import.canceled',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Os dias do filtro de período são os de São Paulo, o fuso da agência (FND-10.2). */
export const AUDIT_TIMEZONE = 'America/Sao_Paulo';

/** Ações no formato `entidade.ação` (ex.: `auth.login`, `user.role_changed`). */
export const AuditActionSchema = z
  .string()
  .max(60)
  .regex(/^[a-z_]+\.[a-z_]+$/);

export const AuditQuerySchema = z
  .strictObject({
    ...paginationShape,
    locationId: UuidSchema.optional(),
    userId: UuidSchema.optional(),
    action: AuditActionSchema.optional(),
    /** Dias no fuso de São Paulo, inclusivos (design: Auditoria). */
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    error: 'A data inicial precisa ser anterior ou igual à final',
    path: ['to'],
  });
export type AuditQuery = z.infer<typeof AuditQuerySchema>;

export interface AuditLogDto {
  id: string;
  action: string;
  entity: string;
  entityId: string | null;
  locationId: string | null;
  userId: string | null;
  /** `null` em ação do sistema. */
  userName: string | null;
  data: unknown;
  createdAt: string;
}
