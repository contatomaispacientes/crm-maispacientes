import { z } from '../zod.js';
import { paginationShape, UuidSchema } from './common.js';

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
