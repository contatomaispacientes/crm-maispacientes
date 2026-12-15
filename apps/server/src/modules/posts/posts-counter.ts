import { Injectable } from '@nestjs/common';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { ScheduledPostsCounter } from '../connections/scheduled-posts-counter';

/**
 * AGE-09.5 (Regra 9): posts distintos com destino da conta que ainda não saiu, agendado ou retido.
 * É o número do aviso de desconexão (CON-08.1).
 */
@Injectable()
export class PostsCounter extends ScheduledPostsCounter {
  constructor(private readonly prisma: AppPrismaService) {
    super();
  }

  countFor(locationId: string, accountId: string): Promise<number> {
    return this.prisma.db.post.count({
      where: {
        locationId,
        deletedAt: null,
        isSeriesTemplate: false,
        targets: {
          some: { accountId, status: { in: ['SCHEDULED', 'QUEUED', 'RETRYING', 'ON_HOLD'] } },
        },
      },
    });
  }
}
