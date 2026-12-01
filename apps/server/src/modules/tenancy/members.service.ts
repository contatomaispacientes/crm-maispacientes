import type { LocationRole, MemberDto } from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import type { User } from '../../generated/prisma/client';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { statusOf } from '../users/users.service';
import { memberNotFound, memberOnly } from './tenancy.errors';

/** Só o que o contrato devolve (e o necessário para derivar a situação). */
const MEMBER_USER = { id: true, name: true, email: true, active: true, passwordHash: true } as const;
type MemberUser = Pick<User, keyof typeof MEMBER_USER>;

/** Vínculos de MEMBER com a sub-conta da URL (FND-05.5). */
@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(locationId: string): Promise<MemberDto[]> {
    const rows = await this.prisma.db.locationUser.findMany({
      where: { locationId },
      select: { role: true, user: { select: MEMBER_USER } },
      orderBy: [{ user: { name: 'asc' } }, { userId: 'asc' }],
    });
    return rows.map(({ user, role }) => toMemberDto(user, role));
  }

  /** Inclui ou troca o papel. Repetir o mesmo papel não grava nada. */
  upsert(agencyId: string, locationId: string, userId: string, role: LocationRole): Promise<MemberDto> {
    return this.prisma.tenantTransaction(async (tx) => {
      const user = await lockUser(tx, agencyId, userId);
      if (user.agencyRole !== 'MEMBER') throw memberOnly();

      const key = { locationId_userId: { locationId, userId } };
      const current = await tx.locationUser.findUnique({ where: key });
      if (current?.role !== role) {
        await tx.locationUser.upsert({
          where: key,
          create: { locationId, userId, agencyId, role },
          update: { role },
        });
        await this.audit.record(
          {
            action: 'member.upserted',
            entity: 'user',
            entityId: userId,
            data: { before: current ? { role: current.role } : null, after: { role } },
          },
          tx,
        );
      }
      return toMemberDto(user, role);
    });
  }

  async remove(agencyId: string, locationId: string, userId: string): Promise<void> {
    await this.prisma.tenantTransaction(async (tx) => {
      await lockUser(tx, agencyId, userId);
      const key = { locationId_userId: { locationId, userId } };
      const current = await tx.locationUser.findUnique({ where: key });
      if (!current) throw memberNotFound();
      await tx.locationUser.delete({ where: key });
      await this.audit.record(
        {
          action: 'member.removed',
          entity: 'user',
          entityId: userId,
          data: { before: { role: current.role } },
        },
        tx,
      );
    });
  }
}

/**
 * `users` não tem RLS: o filtro pela agência é obrigatório. A trava é a mesma de quem muda o papel
 * de agência (UsersService), para um MEMBER promovido ao mesmo tempo não ficar com vínculo.
 */
async function lockUser(tx: TenantTx, agencyId: string, userId: string) {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid AND agency_id = ${agencyId}::uuid FOR UPDATE`;
  const user = await tx.user.findFirst({
    where: { id: userId, agencyId },
    select: { ...MEMBER_USER, agencyRole: true },
  });
  if (!user) throw memberNotFound();
  return user;
}

function toMemberDto(user: MemberUser, role: LocationRole): MemberDto {
  const { id, name, email } = user;
  return { userId: id, name, email, status: statusOf(user), role };
}
