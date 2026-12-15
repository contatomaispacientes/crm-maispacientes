import { type ApprovalAction, type ApprovalStatus, notificationExcerpt } from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import { runInTenant } from '../../common/tenant/tenant-context';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { ClientDecisionsDigestQueue, digestWindowStart } from '../notifications/client-decisions-digest';
import { NotificationsService } from '../notifications/notifications.service';
import { RecipientsService } from '../users/recipients.service';
import type { ApprovalActorRef } from './approval-store';

/** Um passo da aprovação já gravado (depois do commit). */
export interface ApprovalStepDone {
  agencyId: string;
  locationId: string;
  postId: string;
  /** Evento do histórico; nulo quando a transição não mudou o status (nada a notificar). */
  eventId: string | null;
  action: ApprovalAction;
  to: ApprovalStatus;
  by: ApprovalActorRef;
  comment?: string | null;
}

export const approvalDedupeKey = (eventId: string) => `approval-event:${eventId}`;

/**
 * Notificações da aprovação (spec 09, NOT-02.1–02.3, NOT-02.5), chamadas pelo `ApprovalService`
 * depois do commit. Só ações de pessoas (`USER`) e do cliente (`CLIENT`): `AUTO_APPROVE`, `RESET`,
 * `SEND_TO_CLIENT` e tudo do sistema não notificam. Nunca lança (NOT-NF2).
 */
@Injectable()
export class ApprovalNotifier {
  private readonly logger = new Logger(ApprovalNotifier.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly notifications: NotificationsService,
    private readonly recipients: RecipientsService,
    private readonly digest: ClientDecisionsDigestQueue,
  ) {}

  async stepDone(step: ApprovalStepDone): Promise<void> {
    if (!step.eventId || step.by.kind === 'SYSTEM') return;
    const eventId = step.eventId;
    try {
      await runInTenant({ agencyId: step.agencyId, locationId: step.locationId }, () =>
        step.by.kind === 'USER'
          ? this.teamStep(step, step.by.userId, eventId)
          : this.clientStep(step, (step.by as { linkId: string }).linkId, eventId),
      );
    } catch (error) {
      this.logger.warn({
        msg: 'approval_notify_failed',
        locationId: step.locationId,
        postId: step.postId,
        eventId,
        error: error instanceof Error ? error.name : 'unknown',
      });
    }
  }

  /** NOT-02.1 e NOT-02.2: quem agiu nunca recebe o aviso do próprio ato. */
  private async teamStep(step: ApprovalStepDone, userId: string, eventId: string): Promise<void> {
    const { agencyId, locationId, postId } = step;
    const kind =
      step.action === 'SUBMIT' && step.to === 'PENDING_INTERNAL'
        ? ('APPROVAL_REQUESTED' as const)
        : step.action === 'APPROVE'
          ? ('APPROVAL_APPROVED' as const)
          : step.action === 'REQUEST_CHANGES'
            ? ('APPROVAL_CHANGES_REQUESTED' as const)
            : null;
    if (!kind) return;
    const actor = await this.prisma.db.user.findFirst({
      where: { id: userId, agencyId },
      select: { name: true },
    });
    const actorName = actor?.name ?? 'Alguém da equipe';
    const recipients =
      kind === 'APPROVAL_REQUESTED'
        ? await this.recipients.approvers(agencyId, locationId)
        : await this.recipients.postStakeholders(agencyId, locationId, postId);
    await this.notifications.notify({
      agencyId,
      locationId,
      kind,
      recipients: recipients.map((r) => r.userId),
      excludeUserId: userId,
      dedupeKey: approvalDedupeKey(eventId),
      data:
        kind === 'APPROVAL_CHANGES_REQUESTED'
          ? { postId, actorName, excerpt: notificationExcerpt(step.comment) }
          : { postId, actorName },
    });
  }

  /** NOT-02.3: no sino, uma por post; o e-mail sai só no resumo do link (job atrasado). */
  private async clientStep(step: ApprovalStepDone, linkId: string, eventId: string): Promise<void> {
    const { agencyId, locationId, postId } = step;
    const kind =
      step.action === 'CLIENT_APPROVE'
        ? ('CLIENT_APPROVED' as const)
        : step.action === 'CLIENT_REQUEST_CHANGES'
          ? ('CLIENT_CHANGES_REQUESTED' as const)
          : null;
    if (!kind) return;
    const link = await this.prisma.db.approvalLink.findFirst({
      where: { id: linkId, locationId },
      select: { clientName: true },
    });
    const clientName = link?.clientName?.trim() || null;
    const [stakeholders, creator] = await Promise.all([
      this.recipients.postStakeholders(agencyId, locationId, postId),
      this.recipients.linkCreator(agencyId, locationId, linkId),
    ]);
    const dedupeKey = approvalDedupeKey(eventId);
    await this.notifications.notify({
      agencyId,
      locationId,
      kind,
      recipients: [...stakeholders, ...creator].map((r) => r.userId),
      dedupeKey,
      data:
        kind === 'CLIENT_CHANGES_REQUESTED'
          ? { postId, linkId, clientName, excerpt: notificationExcerpt(step.comment) }
          : { postId, linkId, clientName },
    });
    // A janela vem do `created_at` gravado: o resumo junta pelo mesmo relógio.
    const rows = await this.prisma.db.notification.findMany({
      where: { locationId, kind, dedupeKey: { startsWith: dedupeKey } },
      select: { userId: true, createdAt: true },
    });
    for (const row of rows) {
      await this.digest.enqueue({
        agencyId,
        locationId,
        linkId,
        userId: row.userId,
        windowStart: digestWindowStart(row.createdAt),
      });
    }
  }
}
