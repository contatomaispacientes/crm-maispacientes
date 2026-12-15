import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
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
const SELECT = { id: true, name: true, email: true } as const;
const ORDER = { createdAt: 'asc' } as const;

/** Quem acessa a sub-conta agora: OWNER/ADMIN sempre; MEMBER com vínculo nela. */
const accessTo = (agencyId: string, locationId: string): Prisma.UserWhereInput => ({
  OR: [
    { agencyRole: { in: ['OWNER', 'ADMIN'] } },
    { agencyRole: 'MEMBER', memberships: { some: { locationId, agencyId } } },
  ],
});

@Injectable()
export class RecipientsService {
  constructor(private readonly prisma: AppPrismaService) {}

  /**
   * Quem pode aprovar e gerenciar relatórios na sub-conta (spec 09, NOT-02.1, NOT-02.4, NOT-03.2):
   * MEMBERs ativos com `MANAGER` + OWNER/ADMIN ativos que já têm senha.
   */
  async approvers(agencyId: string, locationId: string): Promise<Recipient[]> {
    // Contexto próprio da sub-conta (RLS): vale chamado da api, do worker ou de um teste.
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
        select: SELECT,
        orderBy: ORDER,
      });
      return users.map(toRecipient);
    });
  }

  /**
   * Decisões sobre o post (NOT-02.2, NOT-02.3): o autor e quem fez o último `SUBMIT`, ativos e com
   * acesso à sub-conta. Lê o histórico do post: chamar no contexto da sub-conta (RLS).
   */
  async postStakeholders(agencyId: string, locationId: string, postId: string): Promise<Recipient[]> {
    // Contexto próprio da sub-conta (RLS): vale chamado da api, do worker ou de um teste.
    return runInTenant({ agencyId, locationId }, async () => {
      const [post, submit] = await Promise.all([
        this.prisma.db.post.findFirst({ where: { id: postId, locationId }, select: { createdBy: true } }),
        this.prisma.db.postApprovalEvent.findFirst({
          where: { postId, locationId, action: 'SUBMIT', userId: { not: null } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { userId: true },
        }),
      ]);
      return this.withAccess(agencyId, locationId, [post?.createdBy, submit?.userId]);
    });
  }

  /** O autor do post, ativo e com acesso à sub-conta (NOT-02.4). */
  async postAuthor(agencyId: string, locationId: string, postId: string): Promise<Recipient[]> {
    // Contexto próprio da sub-conta (RLS): vale chamado da api, do worker ou de um teste.
    return runInTenant({ agencyId, locationId }, async () => {
      const post = await this.prisma.db.post.findFirst({
        where: { id: postId, locationId },
        select: { createdBy: true },
      });
      return this.withAccess(agencyId, locationId, [post?.createdBy]);
    });
  }

  /** Quem criou o link de aprovação, ativo e com acesso à sub-conta (NOT-02.3). */
  async linkCreator(agencyId: string, locationId: string, linkId: string): Promise<Recipient[]> {
    // Contexto próprio da sub-conta (RLS): vale chamado da api, do worker ou de um teste.
    return runInTenant({ agencyId, locationId }, async () => {
      const link = await this.prisma.db.approvalLink.findFirst({
        where: { id: linkId, locationId },
        select: { createdBy: true },
      });
      return this.withAccess(agencyId, locationId, [link?.createdBy]);
    });
  }

  private async withAccess(
    agencyId: string,
    locationId: string,
    ids: Array<string | null | undefined>,
  ): Promise<Recipient[]> {
    const wanted = [...new Set(ids.filter((id): id is string => !!id))];
    if (wanted.length === 0) return [];
    const users = await this.prisma.db.user.findMany({
      where: { agencyId, active: true, id: { in: wanted }, ...accessTo(agencyId, locationId) },
      select: SELECT,
      orderBy: ORDER,
    });
    return users.map(toRecipient);
  }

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

const toRecipient = (u: { id: string; name: string; email: string }): Recipient => ({
  userId: u.id,
  name: u.name,
  email: u.email,
});
