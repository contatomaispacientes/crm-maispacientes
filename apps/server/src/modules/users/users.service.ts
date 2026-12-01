import {
  can,
  type Paginated,
  type Permission,
  type UserDto,
  type UserListQuery,
  type UserSort,
  type UserStatus,
  type UserUpdateInput,
} from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { unauthorized } from '../../common/auth/auth.errors';
import { escapeLike } from '../../common/db/escape-like';
import type { Prisma, User } from '../../generated/prisma/client';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { endSessions, resetTotp } from './reset-totp';
import { forbidden, lastOwner, userNotFound } from './users.errors';

/** FND-08.2: o cliente escolhe um nome da lista; o campo do banco é decidido aqui. */
const ORDER_BY: Record<UserSort, Prisma.UserOrderByWithRelationInput[]> = {
  name_asc: [{ name: 'asc' }, { id: 'asc' }],
  created_desc: [{ createdAt: 'desc' }, { id: 'asc' }],
  last_login_desc: [{ lastLoginAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
};

const STATUS_WHERE: Record<UserStatus, Prisma.UserWhereInput> = {
  ACTIVE: { active: true, passwordHash: { not: null } },
  PENDING: { active: true, passwordHash: null },
  INACTIVE: { active: false },
};

/**
 * Usuários e papéis (FND-05). `users` é da classe Sistema (sem RLS): toda consulta daqui filtra
 * pela agência de quem chama.
 */
@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(
    agencyId: string,
    { page, pageSize, search, agencyRole, status, sort }: UserListQuery,
  ): Promise<Paginated<UserDto>> {
    const term = search ? { contains: escapeLike(search), mode: 'insensitive' as const } : undefined;
    const where: Prisma.UserWhereInput = {
      ...(status && STATUS_WHERE[status]),
      agencyId,
      agencyRole,
      ...(term && { OR: [{ name: term }, { email: term }] }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.db.user.findMany({
        where,
        orderBy: ORDER_BY[sort],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.db.user.count({ where }),
    ]);
    return { items: rows.map(toUserDto), page, pageSize, total };
  }

  /** Nome e papel (FND-05.4, FND-05.8, FND-05.9, FND-02.8). */
  update(auth: AccessTokenPayload, id: string, input: UserUpdateInput): Promise<UserDto> {
    return this.manage(auth, id, async ({ tx, target, authorize, keepAnOwner }) => {
      const name = input.name ?? target.name;
      const agencyRole = input.agencyRole ?? target.agencyRole;
      const roleChanged = agencyRole !== target.agencyRole;
      if (roleChanged && (agencyRole === 'OWNER' || target.agencyRole === 'OWNER')) {
        authorize('USERS_MANAGE_OWNERS');
      }
      if (!roleChanged && name === target.name) return target;
      if (roleChanged) await keepAnOwner();

      const updated = await tx.user.update({ where: { id }, data: { name, agencyRole } });
      let removedMemberships = 0;
      if (roleChanged) {
        await endSessions(tx, id);
        // Vínculo com sub-conta é só de MEMBER; os outros papéis já alcançam todas (FND-05.5).
        if (agencyRole !== 'MEMBER') {
          ({ count: removedMemberships } = await tx.locationUser.deleteMany({ where: { userId: id } }));
        }
      }
      await this.audit.record(
        {
          action: 'user.updated',
          entity: 'user',
          entityId: id,
          data: {
            before: { name: target.name, agencyRole: target.agencyRole },
            after: { name, agencyRole },
            ...(removedMemberships > 0 && { removedMemberships }),
          },
        },
        tx,
      );
      return updated;
    });
  }

  /** Desativar e reativar (FND-05.4). Repetir não faz nada. */
  setActive(auth: AccessTokenPayload, id: string, active: boolean): Promise<UserDto> {
    return this.manage(auth, id, async ({ tx, target, authorize, keepAnOwner }) => {
      if (target.agencyRole === 'OWNER') authorize('USERS_MANAGE_OWNERS');
      if (target.active === active) return target;
      if (!active) await keepAnOwner();

      const updated = await tx.user.update({ where: { id }, data: { active } });
      if (!active) await endSessions(tx, id);
      await this.audit.record(
        { action: active ? 'user.activated' : 'user.deactivated', entity: 'user', entityId: id },
        tx,
      );
      return updated;
    });
  }

  /** FND-03.6: de outro usuário. A própria conta desativa com um código válido. */
  async resetTotp(auth: AccessTokenPayload, id: string): Promise<void> {
    await this.manage(auth, id, async ({ tx, target, authorize }) => {
      authorize('USERS_RESET_TOTP');
      if (target.id === auth.sub) throw forbidden();
      await resetTotp(tx, this.audit, target, 'api');
      return target;
    });
  }

  /**
   * Base de toda alteração (design, Regra 5). Numa transação só:
   * 1. trava os OWNER ativos da agência, em ordem de id: alterações concorrentes rodam em fila e
   *    a segunda já enxerga o que a primeira fez;
   * 2. relê quem age: o papel do access token pode ter até 15 min, e quem acabou de ser
   *    rebaixado ou desativado não pode usá-lo para voltar atrás;
   * 3. trava o alvo, para uma renovação de refresh simultânea não escapar da revogação.
   */
  private async manage(
    auth: AccessTokenPayload,
    id: string,
    work: (ctx: {
      tx: TenantTx;
      target: User;
      authorize: (permission: Permission) => void;
      /** FND-05.8: recusa se tirar o alvo do papel deixaria a agência sem OWNER ativo. */
      keepAnOwner: () => Promise<void>;
    }) => Promise<User>,
  ): Promise<UserDto> {
    const { agencyId } = auth;
    const user = await this.prisma.tenantTransaction(async (tx) => {
      // "Ativo" é quem consegue entrar: convite pendente não conta.
      const owners = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM users
        WHERE agency_id = ${agencyId}::uuid AND agency_role = 'OWNER'
          AND active AND password_hash IS NOT NULL
        ORDER BY id
        FOR UPDATE`;
      // Lidos depois da trava: sob READ COMMITTED, uma consulta nova enxerga o que já foi gravado.
      const actor = await tx.user.findFirst({ where: { id: auth.sub, agencyId } });
      if (!actor?.active) throw unauthorized();
      const authorize = (permission: Permission) => {
        if (!can({ agencyRole: actor.agencyRole }, permission)) throw forbidden();
      };
      authorize('USERS_MANAGE');

      await tx.$queryRaw`SELECT id FROM users WHERE id = ${id}::uuid AND agency_id = ${agencyId}::uuid FOR UPDATE`;
      const target = await tx.user.findFirst({ where: { id, agencyId } });
      if (!target) throw userNotFound();

      const keepAnOwner = async () => {
        const others = await tx.user.count({
          where: { ...STATUS_WHERE.ACTIVE, agencyId, agencyRole: 'OWNER', id: { not: id } },
        });
        const isActiveOwner = owners.some((owner) => owner.id === id);
        if (isActiveOwner && others === 0) throw lastOwner();
      };
      return work({ tx, target, authorize, keepAnOwner });
    });
    return toUserDto(user);
  }
}

function statusOf({ active, passwordHash }: User): UserStatus {
  if (!active) return 'INACTIVE';
  return passwordHash ? 'ACTIVE' : 'PENDING';
}

/** Só os campos do contrato: hash de senha e segredo do TOTP nunca saem. */
export function toUserDto(user: User): UserDto {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    agencyRole: user.agencyRole,
    status: statusOf(user),
    totpEnabled: user.totpEnabledAt !== null,
    lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
    createdAt: user.createdAt.toISOString(),
  };
}
