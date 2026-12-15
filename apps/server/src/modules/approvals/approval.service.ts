import {
  type ApprovalAction,
  type ApprovalStatus,
  type AuditAction,
  approvalCommentRequired as commentRequired,
  approvalTransition,
} from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { postNotFound } from '../posts/posts.errors';
import { approvalCommentRequired, approvalTransitionError, postChanged } from './approvals.errors';

/**
 * PROVISÓRIO (spec 08, tarefa 4): o `ApprovalService` de verdade é da tarefa 3. Este arquivo existe
 * só para o link do cliente funcionar e ser testado antes do merge; no merge, fica a versão da
 * tarefa 3 (mesma assinatura de `act`). Não libera destinos retidos (APR-05.2) nem chama o
 * dispatcher: isso é da tarefa 3.
 */
export type ApprovalActorRef =
  { kind: 'USER'; userId: string } | { kind: 'CLIENT'; linkId: string } | { kind: 'SYSTEM' };

export interface ApprovalActInput {
  action: ApprovalAction;
  comment?: string | null;
  version: number;
}

const AUDIT: Partial<Record<ApprovalAction, AuditAction>> = {
  SUBMIT: 'post.approval_submitted',
  APPROVE: 'post.approval_approved',
  REQUEST_CHANGES: 'post.approval_changes_requested',
  SEND_TO_CLIENT: 'post.approval_sent_to_client',
  CLIENT_APPROVE: 'post.approval_client_approved',
  CLIENT_REQUEST_CHANGES: 'post.approval_client_changes_requested',
  AUTO_APPROVE: 'post.approval_approved',
  RESET: 'post.approval_reset',
};

@Injectable()
export class ApprovalService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
  ) {}

  async act(
    locationId: string,
    postId: string,
    { action, comment, version }: ApprovalActInput,
    actor: ApprovalActorRef,
  ): Promise<{ status: ApprovalStatus }> {
    if (commentRequired(action) && !comment) throw approvalCommentRequired();
    return this.prisma.tenantTransaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM posts
        WHERE id = ${postId}::uuid AND location_id = ${locationId}::uuid AND deleted_at IS NULL
          AND NOT is_series_template
        FOR UPDATE`;
      if (rows.length === 0) throw postNotFound();
      const post = await tx.post.findFirstOrThrow({
        where: { id: postId, locationId },
        select: { version: true, approvalStatus: true, location: { select: { approvalMode: true } } },
      });
      if (post.version !== version) throw postChanged();
      const result = approvalTransition(
        post.location.approvalMode,
        post.approvalStatus,
        action,
        actor.kind === 'CLIENT' ? 'CLIENT' : 'MANAGER',
      );
      if (!result.ok) throw approvalTransitionError(result.error);
      await tx.post.update({
        where: { id: postId },
        data: {
          approvalStatus: result.status,
          ...(result.status === 'APPROVED' && { approvedVersion: post.version }),
        },
      });
      await tx.postApprovalEvent.create({
        data: {
          postId,
          locationId,
          action,
          fromStatus: post.approvalStatus,
          toStatus: result.status,
          postVersion: post.version,
          userId: actor.kind === 'USER' ? actor.userId : null,
          linkId: actor.kind === 'CLIENT' ? actor.linkId : null,
          comment: comment ?? null,
        },
      });
      await this.audit.record(
        {
          action: AUDIT[action]!,
          entity: 'post',
          entityId: postId,
          data: {
            from: post.approvalStatus,
            to: result.status,
            version: post.version,
            ...(actor.kind === 'CLIENT' && { linkId: actor.linkId }),
          },
          system: actor.kind !== 'USER',
        },
        tx,
      );
      return { status: result.status };
    });
  }
}
