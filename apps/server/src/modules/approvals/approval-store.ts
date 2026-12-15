import {
  type ApprovalAction,
  type ApprovalActor,
  type ApprovalMode,
  type ApprovalStatus,
  type AuditAction,
  approvalFirstStage,
  approvalTransition,
} from '@crmsociais/shared';
import type { TenantTx } from '../../prisma/app-prisma.service';
import type { AuditService } from '../audit/audit.service';
import { type HeldRow, recordTransitions } from '../posts/holds.service';

/** Quem pediu a transição (seção 3.4): usuário da equipe, cliente pelo link ou o sistema. */
export type ApprovalActorRef =
  { kind: 'USER'; userId: string } | { kind: 'CLIENT'; linkId: string } | { kind: 'SYSTEM' };

/** Auditoria de cada ação (seção 3.7). `AUTO_APPROVE` é uma aprovação, marcada como automática. */
const AUDIT_ACTIONS: Readonly<Record<ApprovalAction, AuditAction>> = {
  SUBMIT: 'post.approval_submitted',
  APPROVE: 'post.approval_approved',
  REQUEST_CHANGES: 'post.approval_changes_requested',
  SEND_TO_CLIENT: 'post.approval_sent_to_client',
  CLIENT_APPROVE: 'post.approval_client_approved',
  CLIENT_REQUEST_CHANGES: 'post.approval_client_changes_requested',
  AUTO_APPROVE: 'post.approval_approved',
  RESET: 'post.approval_reset',
};

export interface ApprovalStep {
  locationId: string;
  postId: string;
  /** Versão do post depois da ação de quem chama (a do evento). */
  postVersion: number;
  mode: ApprovalMode;
  from: ApprovalStatus;
  action: ApprovalAction;
  actor: ApprovalActor;
  by: ApprovalActorRef;
  comment?: string | null;
}

export type ApprovalStepResult =
  | { ok: true; to: ApprovalStatus; released: ReleasedTarget[]; eventId: string | null }
  | { ok: false; error: 'APPROVAL_DISABLED' | 'APPROVAL_INVALID_TRANSITION' };

export interface ReleasedTarget {
  id: string;
  runAt: Date | null;
}

/** Modo de aprovação da sub-conta (APR-01.1), lido na transação de quem chama. */
export async function approvalModeOf(tx: TenantTx, locationId: string): Promise<ApprovalMode> {
  const { approvalMode } = await tx.location.findFirstOrThrow({
    where: { id: locationId },
    select: { approvalMode: true },
  });
  return approvalMode;
}

/**
 * Aplica uma transição (seção 3.2) com o post já travado por quem chama: grava o status (e a versão
 * aprovada), o evento (APR-06.4), a auditoria e, ao chegar a `APPROVED`, libera os destinos retidos
 * pela trava (APR-05.2). Não muda nada se a transição não vale.
 */
export async function applyApprovalStep(
  tx: TenantTx,
  audit: AuditService,
  step: ApprovalStep,
): Promise<ApprovalStepResult> {
  const result = approvalTransition(step.mode, step.from, step.action, step.actor);
  if (!result.ok) return result;
  const to = result.status;
  const { locationId, postId, postVersion, by } = step;
  if (to === step.from) {
    // `RESET` no modo INTERNAL por quem publica: continua aprovado, agora nesta versão (APR-04.1).
    if (to === 'APPROVED') {
      await tx.post.updateMany({ where: { id: postId, locationId }, data: { approvedVersion: postVersion } });
    }
    return { ok: true, to, released: [], eventId: null };
  }

  await tx.post.updateMany({
    where: { id: postId, locationId },
    data: { approvalStatus: to, ...(to === 'APPROVED' && { approvedVersion: postVersion }) },
  });
  const event = await tx.postApprovalEvent.create({
    select: { id: true },
    data: {
      postId,
      locationId,
      action: step.action,
      fromStatus: step.from,
      toStatus: to,
      postVersion,
      userId: by.kind === 'USER' ? by.userId : null,
      linkId: by.kind === 'CLIENT' ? by.linkId : null,
      comment: step.comment?.trim() || null,
    },
  });
  // O comentário fica só no histórico do post: a auditoria leva ids e status (APR-06.4).
  await audit.record(
    {
      action: AUDIT_ACTIONS[step.action],
      entity: 'post',
      entityId: postId,
      data: {
        from: step.from,
        to,
        version: postVersion,
        ...(step.action === 'AUTO_APPROVE' && { auto: true }),
        ...(by.kind === 'CLIENT' && { linkId: by.linkId }),
      },
      // O reinício pela edição (`SYSTEM`) fica na auditoria com quem editou, quando há requisição;
      // as outras ações do sistema (ocorrência de série) ficam sem usuário.
      system: by.kind === 'CLIENT' || (by.kind === 'SYSTEM' && step.action !== 'RESET'),
    },
    tx,
  );
  const released = to === 'APPROVED' ? await releaseApprovalHolds(tx, audit, locationId, [postId]) : [];
  return { ok: true, to, released, eventId: event.id };
}

/**
 * APR-05.1: ocorrência de série recém-criada (spec 06) numa sub-conta que exige aprovação nasce na
 * primeira etapa do modo, com o evento do sistema no histórico (`SUBMIT` ou `SEND_TO_CLIENT`, sem
 * usuário): assim ela aparece em "Aguardando aprovação" e no link do cliente, em vez de ficar
 * retida no envio sem ninguém saber. No modo `NONE`, continua `NONE`.
 */
export async function startOccurrenceApproval(
  tx: TenantTx,
  audit: AuditService,
  locationId: string,
  postId: string,
): Promise<void> {
  const mode = await approvalModeOf(tx, locationId);
  const first = approvalFirstStage(mode);
  if (!first) return;
  const result = await applyApprovalStep(tx, audit, {
    locationId,
    postId,
    postVersion: 1,
    mode,
    from: 'NONE',
    action: first === 'PENDING_CLIENT' ? 'SEND_TO_CLIENT' : 'SUBMIT',
    actor: 'MANAGER',
    by: { kind: 'SYSTEM' },
  });
  if (!result.ok || result.to !== first) throw new Error(`ocorrência sem etapa de aprovação: ${mode}`);
}

/**
 * APR-05.2: destinos retidos por `APPROVAL_PENDING` voltam a `SCHEDULED` com horário futuro e ficam
 * `ON_HOLD` com `OVERDUE` (decisão de vencido da spec 02) com horário passado. Os posts já estão
 * travados por quem chama.
 */
export async function releaseApprovalHolds(
  tx: TenantTx,
  audit: AuditService,
  locationId: string,
  postIds: string[],
): Promise<ReleasedTarget[]> {
  if (postIds.length === 0) return [];
  const rows = await tx.$queryRaw<(HeldRow & { status: string; run_at: Date | null })[]>`
    UPDATE post_targets
       SET status = (CASE WHEN run_at > now() THEN 'SCHEDULED' ELSE 'ON_HOLD' END)::post_target_status,
           hold_reason = (CASE WHEN run_at > now() THEN NULL ELSE 'OVERDUE' END)::post_hold_reason,
           auto_retries = CASE WHEN run_at > now() THEN 0 ELSE auto_retries END,
           status_changed_at = now(), updated_at = now()
     WHERE post_id = ANY(${postIds}::uuid[]) AND location_id = ${locationId}::uuid
       AND status = 'ON_HOLD' AND hold_reason = 'APPROVAL_PENDING'
    RETURNING id, post_id, account_id, status::text AS status, hold_reason::text AS hold_reason, run_at`;
  const released = rows.filter((r) => r.status === 'SCHEDULED');
  const overdue = rows.filter((r) => r.status === 'ON_HOLD');
  if (released.length > 0) await recordTransitions(audit, tx, 'post_target.released', released);
  if (overdue.length > 0) await recordTransitions(audit, tx, 'post_target.held', overdue);
  return released.map((r) => ({ id: r.id, runAt: r.run_at }));
}
