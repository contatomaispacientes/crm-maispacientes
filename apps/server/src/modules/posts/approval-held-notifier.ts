import { Injectable, Logger } from '@nestjs/common';
import { tenantContext } from '../../common/tenant/tenant-context';
import { NotificationsService } from '../notifications/notifications.service';
import { RecipientsService } from '../users/recipients.service';

/** Destino retido na hora do envio por falta de aprovação (`APPROVAL_PENDING`). */
export interface ApprovalHeld {
  postId: string;
  targetId: string;
  runAt: Date | null;
}

/** Uma notificação por post e horário de envio (NOT-02.4): os destinos do mesmo horário juntam. */
export const heldDedupeKey = (held: ApprovalHeld) =>
  `held:${held.postId}:${held.runAt ? held.runAt.toISOString() : 'none'}`;

/**
 * Spec 09, NOT-02.4: o autor e quem pode aprovar ficam sabendo que o post ficou retido. Chamado pelo
 * worker no contexto do tenant do job, depois do commit da retenção. Nunca lança (NOT-NF2).
 */
@Injectable()
export class ApprovalHeldNotifier {
  private readonly logger = new Logger(ApprovalHeldNotifier.name);

  constructor(
    private readonly notifications: NotificationsService,
    private readonly recipients: RecipientsService,
  ) {}

  async held(locationId: string, held: ApprovalHeld): Promise<void> {
    try {
      const { agencyId } = tenantContext.get();
      if (!agencyId) throw new Error('retenção sem agência no contexto');
      const [author, approvers] = await Promise.all([
        this.recipients.postAuthor(agencyId, locationId, held.postId),
        this.recipients.approvers(agencyId, locationId),
      ]);
      await this.notifications.notify({
        agencyId,
        locationId,
        kind: 'APPROVAL_HELD',
        recipients: [...author, ...approvers].map((r) => r.userId),
        dedupeKey: heldDedupeKey(held),
        data: { postId: held.postId, targetId: held.targetId },
      });
    } catch (error) {
      this.logger.warn({
        msg: 'approval_held_notify_failed',
        locationId,
        targetId: held.targetId,
        error: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
}
