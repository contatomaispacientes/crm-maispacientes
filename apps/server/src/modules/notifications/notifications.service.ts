import {
  type NotificationData,
  type NotificationGroup,
  type NotificationKind,
  parseNotificationData,
} from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import { runInTenant } from '../../common/tenant/tenant-context';
import type { Prisma } from '../../generated/prisma/client';
import { AppPrismaService } from '../../prisma/app-prisma.service';

/** Evento a notificar (spec 09, seção 3.4): o contrato entre as tarefas 3 e 4. */
export interface NotifyEvent {
  agencyId: string;
  locationId: string;
  kind: NotificationKind;
  /** userIds já resolvidos. */
  recipients: string[];
  /** Quem fez a ação. */
  excludeUserId?: string | null;
  /** Por evento; único por pessoa. */
  dedupeKey: string;
  data: NotificationData;
}

/**
 * STUB da tarefa 4 (spec 09): mesma assinatura da seção 3.4, trocado no merge pela versão da
 * tarefa 3. Grava as linhas (sem o e-mail `notification-email`) e lê as preferências.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(private readonly prisma: AppPrismaService) {}

  async notify(e: NotifyEvent): Promise<void> {
    try {
      const users = [...new Set(e.recipients)].filter((id) => id !== e.excludeUserId);
      if (users.length === 0) return;
      const data = parseNotificationData(e.kind, e.data) as Prisma.InputJsonValue;
      await runInTenant({ agencyId: e.agencyId, locationId: e.locationId }, () =>
        this.prisma.db.notification.createMany({
          data: users.map((userId) => ({
            agencyId: e.agencyId,
            locationId: e.locationId,
            userId,
            kind: e.kind,
            data,
            dedupeKey: e.dedupeKey,
          })),
          skipDuplicates: true,
        }),
      );
    } catch (error) {
      this.logger.warn({
        msg: 'notify_failed',
        locationId: e.locationId,
        kind: e.kind,
        error: error instanceof Error ? error.name : 'unknown',
      });
    }
  }

  async emailEnabled(agencyId: string, userId: string, group: NotificationGroup): Promise<boolean> {
    const row = await runInTenant({ agencyId }, () =>
      this.prisma.db.notificationPreference.findFirst({
        where: { userId, agencyId },
        select: { emailDisabled: true },
      }),
    );
    return !row?.emailDisabled.includes(group);
  }
}
