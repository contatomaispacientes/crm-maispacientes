import { Injectable } from '@nestjs/common';
import { tenantContext } from '../../common/tenant/tenant-context';
import { AppPrismaService } from '../../prisma/app-prisma.service';

/** NOT-01.7: idade a partir da qual a notificação some. */
export const NOTIFICATION_MAX_AGE_DAYS = 90;
const DAY_MS = 86_400_000;
const BATCH_SIZE = 1_000;

/**
 * Apaga, em lotes, as notificações da agência do contexto com mais de 90 dias (job
 * `notifications-cleanup`, aberto em `runInTenant` da agência: o RLS limita a ela).
 */
@Injectable()
export class NotificationsCleanupService {
  constructor(private readonly prisma: AppPrismaService) {}

  async purge(now = new Date()): Promise<number> {
    const { agencyId } = tenantContext.get();
    if (!agencyId) throw new Error('limpeza das notificações sem agência no contexto');
    const before = new Date(now.getTime() - NOTIFICATION_MAX_AGE_DAYS * DAY_MS);
    let deleted = 0;
    for (;;) {
      const batch = await this.prisma.db.notification.findMany({
        where: { agencyId, createdAt: { lt: before } },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
        take: BATCH_SIZE,
      });
      if (batch.length === 0) break;
      const result = await this.prisma.db.notification.deleteMany({
        where: { agencyId, id: { in: batch.map((n) => n.id) } },
      });
      deleted += result.count;
      if (batch.length < BATCH_SIZE) break;
    }
    return deleted;
  }
}
