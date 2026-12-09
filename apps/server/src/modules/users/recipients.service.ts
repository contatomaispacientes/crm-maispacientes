import { Injectable } from '@nestjs/common';
import { AppPrismaService } from '../../prisma/app-prisma.service';

export interface Recipient {
  userId: string;
  name: string;
  email: string;
}

/**
 * Quem recebe os avisos de uma sub-conta (design da spec 01, Regra 7). `users` é classe Sistema:
 * toda consulta filtra a agência aqui; os vínculos (`location_users`) passam pelo RLS de agência.
 */
@Injectable()
export class RecipientsService {
  constructor(private readonly prisma: AppPrismaService) {}

  /** MEMBERs ativos com `MANAGER` na sub-conta + OWNER/ADMIN ativos que já têm senha (CON-06.2). */
  async connectionNotice(agencyId: string, locationId: string): Promise<Recipient[]> {
    const users = await this.prisma.db.user.findMany({
      where: {
        agencyId,
        active: true,
        OR: [
          { agencyRole: { in: ['OWNER', 'ADMIN'] }, passwordHash: { not: null } },
          { agencyRole: 'MEMBER', memberships: { some: { locationId, agencyId, role: 'MANAGER' } } },
        ],
      },
      select: { id: true, name: true, email: true },
      orderBy: { createdAt: 'asc' },
    });
    return users.map((u) => ({ userId: u.id, name: u.name, email: u.email }));
  }
}
