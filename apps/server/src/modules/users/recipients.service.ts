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

  /**
   * Falha de publicação (AGE-08.6, Regra 10 da spec 02): o autor do post, se ativo, e os MEMBERs
   * ativos com `MANAGER` na sub-conta. EDITOR e VIEWER só recebem quando são o autor. O autor que
   * perdeu o acesso à sub-conta não recebe (o e-mail fala do cliente).
   */
  async postFailed(agencyId: string, locationId: string, authorId: string): Promise<Recipient[]> {
    const users = await this.prisma.db.user.findMany({
      where: {
        agencyId,
        active: true,
        OR: [
          {
            id: authorId,
            OR: [
              { agencyRole: { in: ['OWNER', 'ADMIN'] } },
              { memberships: { some: { locationId, agencyId } } },
            ],
          },
          { agencyRole: 'MEMBER', memberships: { some: { locationId, agencyId, role: 'MANAGER' } } },
        ],
      },
      select: { id: true, name: true, email: true },
      orderBy: { createdAt: 'asc' },
    });
    return users.map((u) => ({ userId: u.id, name: u.name, email: u.email }));
  }

  /**
   * Contas conectadas pelo convite (CON-10.7, Regra 10): quem criou o convite; se estiver inativo,
   * os MEMBERs ativos com `MANAGER` na sub-conta; sem nenhum, os OWNER/ADMIN ativos com senha.
   */
  async inviteAccountsConnected(
    agencyId: string,
    locationId: string,
    creatorId: string,
  ): Promise<Recipient[]> {
    const select = { id: true, name: true, email: true } as const;
    const orderBy = { createdAt: 'asc' } as const;
    const creator = await this.prisma.db.user.findFirst({
      where: { id: creatorId, agencyId, active: true },
      select,
    });
    let users = creator ? [creator] : [];
    if (users.length === 0) {
      users = await this.prisma.db.user.findMany({
        where: {
          agencyId,
          active: true,
          agencyRole: 'MEMBER',
          memberships: { some: { locationId, agencyId, role: 'MANAGER' } },
        },
        select,
        orderBy,
      });
    }
    if (users.length === 0) {
      users = await this.prisma.db.user.findMany({
        where: {
          agencyId,
          active: true,
          agencyRole: { in: ['OWNER', 'ADMIN'] },
          passwordHash: { not: null },
        },
        select,
        orderBy,
      });
    }
    return users.map((u) => ({ userId: u.id, name: u.name, email: u.email }));
  }
}
