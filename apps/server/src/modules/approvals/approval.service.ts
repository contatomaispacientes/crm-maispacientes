import {
  type ApprovalAction,
  type ApprovalActor,
  type ApprovalEvent,
  type ApprovalMode,
  type ApprovalStatus,
  approvalCommentRequired,
  can,
} from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import { tenantContext } from '../../common/tenant/tenant-context';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { PostDispatcher } from '../posts/post-dispatcher';
import { assertNotNative, forbidden, postNotFound } from '../posts/posts.errors';
import { ApprovalNotifier } from './approval-notifier';
import {
  type ApprovalActorRef,
  applyApprovalStep,
  approvalModeOf,
  type ReleasedTarget,
  releaseApprovalHolds,
} from './approval-store';
import {
  approvalCommentRequired as approvalCommentMissing,
  approvalInvalidTransition,
  approvalTransitionError,
  postChanged,
} from './approvals.errors';

export type { ApprovalActorRef } from './approval-store';

export interface ApprovalActInput {
  action: ApprovalAction;
  comment?: string | null;
  /** Versão do post que quem decide viu (APR-03.5, APR-03.6). */
  version: number;
}

export interface ApprovalActResult {
  status: ApprovalStatus;
  version: number;
}

/** Regra 2.6 da spec 02: o que vence em até 10 min vai direto ao dispatcher. */
const KICK_WINDOW_MS = 10 * 60_000;

/** Ações da equipe que exigem `POSTS_PUBLISH` (APR-06.1); `SUBMIT` basta `POSTS_EDIT`. */
const PUBLISH_ACTIONS: ReadonlySet<ApprovalAction> = new Set([
  'APPROVE',
  'REQUEST_CHANGES',
  'SEND_TO_CLIENT',
  'AUTO_APPROVE',
]);

/** O cliente decide com as palavras da equipe; a máquina tem ações próprias para ele. */
const CLIENT_ACTIONS: Partial<Record<ApprovalAction, ApprovalAction>> = {
  APPROVE: 'CLIENT_APPROVE',
  REQUEST_CHANGES: 'CLIENT_REQUEST_CHANGES',
  CLIENT_APPROVE: 'CLIENT_APPROVE',
  CLIENT_REQUEST_CHANGES: 'CLIENT_REQUEST_CHANGES',
};

/**
 * Aprovação do post (spec 08, seção 3.4): a máquina de estados do shared aplicada com o post travado
 * (a mesma trava da reserva do envio: aprovar × publicar fica serializado, APR-NF2), o histórico, a
 * auditoria e a liberação dos destinos retidos (APR-05.2). Usado pelas rotas da equipe e pelo link
 * do cliente (tarefa 4).
 */
@Injectable()
export class ApprovalService {
  private readonly logger = new Logger(ApprovalService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
    private readonly dispatcher: PostDispatcher,
    private readonly notifier: ApprovalNotifier,
  ) {}

  /** APR-02.1–02.3, APR-03.5, APR-03.6, APR-05.2, APR-06.1, APR-06.4. */
  async act(
    locationId: string,
    postId: string,
    input: ApprovalActInput,
    actor: ApprovalActorRef,
  ): Promise<ApprovalActResult> {
    const { action, role } = resolveActor(input.action, actor);
    // O schema já recusa (400); defesa para quem chama o service direto (link do cliente).
    if (approvalCommentRequired(action) && !input.comment?.trim()) throw approvalCommentMissing();

    const now = new Date();
    const { result, released, eventId } = await this.prisma.tenantTransaction(async (tx) => {
      const post = await lockForApproval(tx, locationId, postId);
      if (post.version !== input.version) throw postChanged();
      const mode = await approvalModeOf(tx, locationId);
      const step = await applyApprovalStep(tx, this.audit, {
        locationId,
        postId,
        postVersion: post.version,
        mode,
        from: post.approvalStatus,
        action,
        actor: role,
        by: actor,
        comment: input.comment,
      });
      if (!step.ok) throw approvalTransitionError(step.error);
      return {
        result: { status: step.to, version: post.version },
        released: step.released,
        eventId: step.eventId,
      };
    });
    await this.kickReleased(locationId, released, now);
    // Spec 09: depois do commit; falhar aqui não desfaz a decisão (NOT-NF2).
    const { agencyId } = tenantContext.get();
    if (agencyId) {
      await this.notifier.stepDone({
        agencyId,
        locationId,
        postId,
        eventId,
        action,
        to: result.status,
        by: actor,
        comment: input.comment,
      });
    }
    return result;
  }

  /**
   * APR-01.1, APR-01.3: a regra nova vale para o que ainda não saiu; os status ficam. Sem aprovação
   * (`NONE`), nada mais retém: os destinos que a trava segurou seguem a regra da liberação.
   */
  async setMode(locationId: string, mode: ApprovalMode): Promise<ApprovalMode> {
    const now = new Date();
    const released = await this.prisma.tenantTransaction(async (tx) => {
      const current = await approvalModeOf(tx, locationId);
      if (current === mode) return [];
      await tx.location.updateMany({ where: { id: locationId }, data: { approvalMode: mode } });
      await this.audit.record(
        {
          action: 'location.approval_mode_changed',
          entity: 'location',
          entityId: locationId,
          data: { before: current, after: mode },
        },
        tx,
      );
      if (mode !== 'NONE') return [];
      const held = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM posts
         WHERE location_id = ${locationId}::uuid
           AND id IN (SELECT post_id FROM post_targets
                       WHERE location_id = ${locationId}::uuid
                         AND status = 'ON_HOLD' AND hold_reason = 'APPROVAL_PENDING')
         ORDER BY id FOR UPDATE`;
      return releaseApprovalHolds(
        tx,
        this.audit,
        locationId,
        held.map((p) => p.id),
      );
    });
    await this.kickReleased(locationId, released, now);
    return mode;
  }

  /** APR-02.4: histórico do post, com o nome de quem agiu (pessoa da equipe ou cliente do link). */
  async events(locationId: string, postId: string): Promise<ApprovalEvent[]> {
    return this.prisma.tenantTransaction(async (tx) => {
      const post = await tx.post.findFirst({
        where: { id: postId, locationId, deletedAt: null, isSeriesTemplate: false },
        select: { id: true },
      });
      if (!post) throw postNotFound();
      const rows = await tx.postApprovalEvent.findMany({
        where: { postId, locationId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        include: { user: { select: { name: true } }, link: { select: { clientName: true } } },
      });
      return rows.map((row) => ({
        id: row.id,
        action: row.action,
        fromStatus: row.fromStatus,
        toStatus: row.toStatus,
        postVersion: row.postVersion,
        actor: row.userId
          ? { kind: 'USER' as const, name: row.user?.name ?? null }
          : row.linkId
            ? { kind: 'CLIENT' as const, name: row.link?.clientName ?? null }
            : { kind: 'SYSTEM' as const, name: null },
        linkId: row.linkId,
        comment: row.comment,
        createdAt: row.createdAt.toISOString(),
      }));
    });
  }

  /** Depois do commit, como o `resolve` (Regra 2.6): falhar aqui não desfaz nada; o ciclo de 5 s cobre. */
  private async kickReleased(locationId: string, released: ReleasedTarget[], now: Date): Promise<void> {
    const soon = released
      .filter((t) => t.runAt && t.runAt.getTime() <= now.getTime() + KICK_WINDOW_MS)
      .map((t) => t.id);
    if (soon.length === 0) return;
    try {
      await this.dispatcher.kick(locationId, soon);
    } catch (error) {
      this.logger.warn({ locationId, err: (error as Error).name }, 'dispatcher kick falhou');
    }
  }
}

/**
 * Trava o post e os destinos na ordem do gatilho e da reserva do envio (a mesma do `PostsService`).
 * Post apagado, modelo de série ou de outra sub-conta: 404.
 */
async function lockForApproval(tx: TenantTx, locationId: string, postId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM posts
    WHERE id = ${postId}::uuid AND location_id = ${locationId}::uuid AND deleted_at IS NULL
      AND NOT is_series_template
    FOR UPDATE`;
  if (rows.length === 0) throw postNotFound();
  await tx.$queryRaw`SELECT id FROM post_targets WHERE post_id = ${postId}::uuid FOR UPDATE`;
  const post = await tx.post.findFirstOrThrow({
    where: { id: postId, locationId },
    select: { version: true, approvalStatus: true, native: true },
  });
  // HIS-02.7: post importado da rede não entra na aprovação (nenhuma ação, nem do cliente).
  assertNotNative(post);
  return post;
}

/**
 * Papel na máquina (seção 3.2) e a ação efetiva. Usuário: pelo papel na sub-conta da requisição,
 * 403 quando falta `POSTS_PUBLISH` (APR-06.1). Cliente: só as decisões dele. Sistema: age como quem
 * publica.
 */
function resolveActor(
  requested: ApprovalAction,
  actor: ApprovalActorRef,
): { action: ApprovalAction; role: ApprovalActor } {
  if (actor.kind === 'CLIENT') {
    const action = CLIENT_ACTIONS[requested];
    if (!action) throw approvalInvalidTransition();
    return { action, role: 'CLIENT' };
  }
  if (actor.kind === 'SYSTEM') return { action: requested, role: 'MANAGER' };
  const { agencyRole, locationRole } = tenantContext.get();
  const role = agencyRole ? { agencyRole, locationRole } : null;
  if (role && can(role, 'POSTS_PUBLISH')) return { action: requested, role: 'MANAGER' };
  if (!role || !can(role, 'POSTS_EDIT') || PUBLISH_ACTIONS.has(requested)) throw forbidden();
  return { action: requested, role: 'EDITOR' };
}
