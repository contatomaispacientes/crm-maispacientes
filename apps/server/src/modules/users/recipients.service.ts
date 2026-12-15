import { Injectable } from '@nestjs/common';
import { runInTenant } from '../../common/tenant/tenant-context';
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

  /**
   * Quem pode aprovar na sub-conta (spec 09, 3.4; NOT-02.1, NOT-03.2): MEMBERs ativos com `MANAGER`
   * + OWNER/ADMIN ativos que já têm senha. Só ids: vão direto para `NotificationsService.notify`.
   */
  async approvers(agencyId: string, locationId: string): Promise<string[]> {
    return runInTenant({ agencyId, locationId }, async () => {
      const users = await this.prisma.db.user.findMany({
        where: {
          agencyId,
          active: true,
          OR: [
            { agencyRole: { in: ['OWNER', 'ADMIN'] }, passwordHash: { not: null } },
            { agencyRole: 'MEMBER', memberships: { some: { locationId, agencyId, role: 'MANAGER' } } },
          ],
        },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
      });
      return users.map((u) => u.id);
    });
  }

  /**
   * Interessados num post (NOT-02.2, NOT-02.4): o autor e quem fez o último `SUBMIT`, se ainda
   * ativos e com acesso à sub-conta. Post de outra sub-conta ou apagado: ninguém.
   */
  async postStakeholders(agencyId: string, locationId: string, postId: string): Promise<string[]> {
    return runInTenant({ agencyId, locationId }, async () => {
      const post = await this.prisma.db.post.findFirst({
        where: { id: postId, locationId, deletedAt: null },
        select: { createdBy: true },
      });
      if (!post) return [];
      const submit = await this.prisma.db.postApprovalEvent.findFirst({
        where: { postId, locationId, action: 'SUBMIT', userId: { not: null } },
        orderBy: { createdAt: 'desc' },
        select: { userId: true },
      });
      const candidates = [post.createdBy, ...(submit?.userId ? [submit.userId] : [])];
      return this.withAccess(agencyId, locationId, candidates);
    });
  }

  /** Quem criou o link de aprovação (NOT-02.3), se ainda ativo e com acesso à sub-conta. */
  async linkCreator(agencyId: string, locationId: string, linkId: string): Promise<string[]> {
    return runInTenant({ agencyId, locationId }, async () => {
      const link = await this.prisma.db.approvalLink.findFirst({
        where: { id: linkId, locationId },
        select: { createdBy: true },
      });
      return link ? this.withAccess(agencyId, locationId, [link.createdBy]) : [];
    });
  }

  /** Os `ids` ativos que ainda alcançam a sub-conta (OWNER/ADMIN sempre; MEMBER com vínculo), na ordem dada. */
  private async withAccess(agencyId: string, locationId: string, ids: string[]): Promise<string[]> {
    const unique = [...new Set(ids)];
    const users = await this.prisma.db.user.findMany({
      where: {
        id: { in: unique },
        agencyId,
        active: true,
        OR: [{ agencyRole: { in: ['OWNER', 'ADMIN'] } }, { memberships: { some: { locationId, agencyId } } }],
      },
      select: { id: true },
    });
    const allowed = new Set(users.map((u) => u.id));
    return unique.filter((id) => allowed.has(id));
  }
}
