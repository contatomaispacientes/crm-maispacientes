/** Contratos da aprovação (spec 08, seções 3.4 e 3.5): ações, modo, link e página do cliente. */
import {
  APPROVAL_ACTIONS,
  APPROVAL_CLIENT_NAME_MAX,
  APPROVAL_COMMENT_MAX,
  APPROVAL_DECISIONS,
  APPROVAL_FILTERS,
  APPROVAL_LINK_MAX_DAYS,
  APPROVAL_LINK_VALIDITY,
  APPROVAL_MODES,
  APPROVAL_STATUSES,
  APPROVAL_TEAM_ACTIONS,
  type ApprovalAction,
  type ApprovalStatus,
} from '../approval.js';
import type { PostFormat } from '../posts.js';
import type { SocialPlatform } from '../social.js';
import { z } from '../zod.js';
import { PaginationSchema, UuidSchema } from './common.js';
import { ConnectInviteTokenSchema } from './connections.js';

export const ApprovalModeEnum = z.enum(APPROVAL_MODES);
export const ApprovalStatusEnum = z.enum(APPROVAL_STATUSES);
export const ApprovalActionEnum = z.enum(APPROVAL_ACTIONS);
export const ApprovalFilterEnum = z.enum(APPROVAL_FILTERS);

const DAY_MS = 86_400_000;
const COMMENT_REQUIRED = { error: 'Escreva o que precisa ser ajustado', path: ['comment'] };

/** Comentário: trim, até 2.000 caracteres, sem byte nulo; vazio conta como ausente. */
const ApprovalComment = z
  .string()
  .trim()
  .max(APPROVAL_COMMENT_MAX)
  .refine((value) => !value.includes('\u0000'), { error: 'Contém um caractere inválido' })
  .transform((value) => (value === '' ? undefined : value));

const PostVersion = z.number().int().positive();

/** `POST .../posts/:postId/approval` (seção 3.4); comentário obrigatório no "Pedir ajuste". */
export const ApprovalActionBody = z
  .strictObject({
    action: z.enum(APPROVAL_TEAM_ACTIONS),
    comment: ApprovalComment.optional(),
    version: PostVersion,
  })
  .refine((body) => body.action !== 'REQUEST_CHANGES' || body.comment !== undefined, COMMENT_REQUIRED);
export type ApprovalActionInput = z.infer<typeof ApprovalActionBody>;

/** `PUT .../approval-mode` (APR-01.1). */
export const ApprovalModeBody = z.strictObject({ mode: ApprovalModeEnum });
export type ApprovalModeInput = z.infer<typeof ApprovalModeBody>;

/** Evento do histórico (APR-02.4). O cliente aparece pelo nome informado no link. */
export interface ApprovalEvent {
  id: string;
  action: ApprovalAction;
  fromStatus: ApprovalStatus;
  toStatus: ApprovalStatus;
  postVersion: number;
  /** `USER`: alguém da equipe; `CLIENT`: decisão pelo link; `SYSTEM`: reinício pela edição. */
  actor: { kind: 'USER' | 'CLIENT' | 'SYSTEM'; name: string | null };
  linkId: string | null;
  comment: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------------------------------------
// Link do cliente: rotas internas (seção 3.5)
// ---------------------------------------------------------------------------------------------

export const ApprovalLinkCreateBody = z
  .strictObject({
    /** Dias locais (fuso da sub-conta), inclusivos. */
    fromDate: z.iso.date(),
    toDate: z.iso.date(),
    clientName: z
      .string()
      .trim()
      .max(APPROVAL_CLIENT_NAME_MAX)
      .refine((value) => !value.includes('\u0000'), { error: 'Contém um caractere inválido' })
      .transform((value) => (value === '' ? null : value))
      .nullable()
      .default(null),
    expiresInDays: z
      .number()
      .int()
      .min(APPROVAL_LINK_VALIDITY.min)
      .max(APPROVAL_LINK_VALIDITY.max)
      .default(APPROVAL_LINK_VALIDITY.default),
    includePosts: z.boolean().default(false),
  })
  .refine((body) => body.fromDate <= body.toDate, {
    error: 'A data inicial precisa ser anterior ou igual à final',
    path: ['toDate'],
  })
  .refine((body) => (Date.parse(body.toDate) - Date.parse(body.fromDate)) / DAY_MS < APPROVAL_LINK_MAX_DAYS, {
    error: `O período pode ter no máximo ${APPROVAL_LINK_MAX_DAYS} dias`,
    path: ['toDate'],
  });
export type ApprovalLinkCreateInput = z.infer<typeof ApprovalLinkCreateBody>;

export const ApprovalLinkListQuery = PaginationSchema;
export type ApprovalLinkListQueryInput = z.infer<typeof ApprovalLinkListQuery>;

/** Estado calculado na leitura, como o convite de conexão. */
export type ApprovalLinkStatus = 'ACTIVE' | 'EXPIRED' | 'REVOKED';

/** Link como a lista o devolve (APR-03.8); nunca traz o token nem o hash. */
export interface ApprovalLinkSummary {
  id: string;
  clientName: string | null;
  fromDate: string;
  toDate: string;
  /** Últimos 4 caracteres do token (APR-03.2). */
  tokenHint: string;
  expiresAt: string;
  revokedAt: string | null;
  status: ApprovalLinkStatus;
  lastViewedAt: string | null;
  createdBy: { name: string };
  createdAt: string;
  /** Posts do período por status de aprovação visível ao cliente. */
  counts: { approved: number; pending: number; changesRequested: number };
}

export interface ApprovalLinkList {
  items: ApprovalLinkSummary[];
  page: number;
  pageSize: number;
  total: number;
}

/** Resposta da criação: `url` só existe aqui (APR-03.2). */
export interface ApprovalLinkCreateResponse {
  link: ApprovalLinkSummary;
  url: string;
}

// ---------------------------------------------------------------------------------------------
// Link do cliente: rotas públicas (seção 3.5)
// ---------------------------------------------------------------------------------------------

/** Mesmo formato de token do convite de conexão (ADR-017). */
export const ApprovalInspectBody = ConnectInviteTokenSchema;
export type ApprovalInspectInput = z.infer<typeof ApprovalInspectBody>;

export const ApprovalDecisionBody = ConnectInviteTokenSchema.extend({
  postId: UuidSchema,
  version: PostVersion,
  decision: z.enum(APPROVAL_DECISIONS),
  comment: ApprovalComment.optional(),
})
  .strict()
  .refine((body) => body.decision !== 'REQUEST_CHANGES' || body.comment !== undefined, COMMENT_REQUIRED);
export type ApprovalDecisionInput = z.infer<typeof ApprovalDecisionBody>;

/** Prévia de um post na página do cliente (APR-03.4). Nada de comentários internos. */
export interface ApprovalPostView {
  id: string;
  version: number;
  /** `coalesce(scheduledAt, plannedAt)`. */
  at: string;
  status: Extract<ApprovalStatus, 'PENDING_CLIENT' | 'APPROVED' | 'CHANGES_REQUESTED'>;
  targets: Array<{
    platform: SocialPlatform;
    accountName: string;
    accountAvatarUrl: string | null;
    format: PostFormat;
    caption: string;
    firstComment: string | null;
    /** Colaboradores do Instagram (COL-04.1). Opcional até o servidor preencher (tarefa 3 da spec 16). */
    collaborators?: string[];
  }>;
  media: Array<{ url: string; kind: 'IMAGE' | 'VIDEO'; width: number | null; height: number | null }>;
  /** Último comentário do próprio cliente (pedido de ajuste), se houver. */
  lastClientComment: string | null;
}

export interface ApprovalInspectResponse {
  agencyName: string;
  locationName: string;
  timezone: string;
  fromDate: string;
  toDate: string;
  clientName: string | null;
  posts: ApprovalPostView[];
  /** Progresso "N de M aprovados" (APR-03.4). */
  counts: { total: number; approved: number; pending: number; changesRequested: number };
}
