import {
  can,
  type Paginated,
  type Permission,
  type UserDto,
  type UserInviteInput,
  type UserListQuery,
  type UserSort,
  type UserStatus,
  type UserUpdateInput,
} from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { unauthorized } from '../../common/auth/auth.errors';
import { escapeLike } from '../../common/db/escape-like';
import { Prisma, type User } from '../../generated/prisma/client';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { revokeMcpAuthorizationsOfUser } from '../mcp-auth/mcp-revocation';
import { hashInviteToken, INVITE_TTL_MS, newInviteToken } from './invite-token';
import { MailQueue } from './mail-queue';
import { endSessions, resetTotp } from './reset-totp';
import {
  emailInUse,
  forbidden,
  inviteNotPending,
  inviteNotQueued,
  lastOwner,
  userNotFound,
} from './users.errors';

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
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailQueue,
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

  /** Cria o usuário pendente e manda o link por e-mail (FND-05.1, FND-05.9). */
  async invite(auth: AccessTokenPayload, input: UserInviteInput): Promise<UserDto> {
    const { agencyId } = auth;
    const { user, invite } = await this.prisma
      .tenantTransaction(async (tx) => {
        const { authorize } = await this.lockOwnersAndActor(tx, auth);
        if (input.agencyRole === 'OWNER') authorize('USERS_MANAGE_OWNERS');
        const user = await tx.user.create({ data: { ...input, agencyId } });
        const invite = await createInvite(tx, user.id, auth.sub);
        await this.audit.record(
          { action: 'user.invited', entity: 'user', entityId: user.id, data: { ...input } },
          tx,
        );
        return { user, invite };
      })
      .catch((error: unknown) => {
        // E-mail é único no banco inteiro; a restrição decide, inclusive entre requisições juntas.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw emailInUse();
        }
        throw error;
      });
    await this.sendInvite(user, invite);
    return toUserDto(user);
  }

  /** Link novo para quem ainda não tem senha; os anteriores deixam de valer (FND-05.4). */
  async resendInvite(auth: AccessTokenPayload, id: string): Promise<void> {
    let invite: NewInvite | undefined;
    let pending: User | undefined;
    await this.manage(auth, id, async ({ tx, target, authorize }) => {
      if (target.agencyRole === 'OWNER') authorize('USERS_MANAGE_OWNERS');
      if (statusOf(target) !== 'PENDING') throw inviteNotPending();
      await tx.userInvite.updateMany({ where: { userId: id, usedAt: null }, data: { usedAt: new Date() } });
      invite = await createInvite(tx, id, auth.sub);
      pending = target;
      await this.audit.record({ action: 'user.invite_resent', entity: 'user', entityId: id }, tx);
      return target;
    });
    await this.sendInvite(pending!, invite!);
  }

  /** Depois do commit: o worker não pode mandar um link que ainda não está no banco. */
  private async sendInvite(user: User, { id, token }: NewInvite): Promise<void> {
    try {
      await this.mail.enqueueInvite(id, {
        agencyId: user.agencyId,
        locationId: null,
        to: user.email,
        name: user.name,
        token,
      });
    } catch (error) {
      this.logger.error({ msg: 'invite_enqueue_failed', inviteId: id, error: (error as Error).message });
      throw inviteNotQueued();
    }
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
        // MCP-01.6: rebaixado a MEMBER, a conexão do Claude que ele autorizou cai na hora.
        if (agencyRole === 'MEMBER') await revokeMcpAuthorizationsOfUser(tx, this.audit, id, 'user_demoted');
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
      if (!active) {
        await endSessions(tx, id);
        // MCP-01.6: as conexões do Claude que a pessoa autorizou caem junto.
        await revokeMcpAuthorizationsOfUser(tx, this.audit, id, 'user_deactivated');
      }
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
   * Trava os OWNER ativos da agência, em ordem de id (alterações concorrentes rodam em fila e a
   * segunda já enxerga o que a primeira fez), e relê quem age: o papel do access token pode ter
   * até 15 min, e quem acabou de ser rebaixado ou desativado não pode usá-lo.
   */
  private async lockOwnersAndActor(tx: TenantTx, { sub, agencyId }: AccessTokenPayload) {
    // "Ativo" é quem consegue entrar: convite pendente não conta.
    const owners = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM users
      WHERE agency_id = ${agencyId}::uuid AND agency_role = 'OWNER'
        AND active AND password_hash IS NOT NULL
      ORDER BY id
      FOR UPDATE`;
    // Lido depois da trava: sob READ COMMITTED, uma consulta nova enxerga o que já foi gravado.
    const actor = await tx.user.findFirst({ where: { id: sub, agencyId } });
    if (!actor?.active) throw unauthorized();
    const authorize = (permission: Permission) => {
      if (!can({ agencyRole: actor.agencyRole }, permission)) throw forbidden();
    };
    authorize('USERS_MANAGE');
    return { owners, authorize };
  }

  /**
   * Base de toda alteração (design, Regra 5). Numa transação só:
   * 1. trava os OWNER ativos e relê quem age (`lockOwnersAndActor`);
   * 2. trava o alvo, para uma renovação de refresh simultânea não escapar da revogação.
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
      const { owners, authorize } = await this.lockOwnersAndActor(tx, auth);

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

interface NewInvite {
  id: string;
  /** Em claro só até o e-mail; no banco fica o hash. */
  token: string;
}

async function createInvite(tx: TenantTx, userId: string, createdBy: string): Promise<NewInvite> {
  const token = newInviteToken();
  const { id } = await tx.userInvite.create({
    data: {
      userId,
      createdBy,
      tokenHash: hashInviteToken(token),
      expiresAt: new Date(Date.now() + INVITE_TTL_MS),
    },
  });
  return { id, token };
}

export function statusOf({ active, passwordHash }: Pick<User, 'active' | 'passwordHash'>): UserStatus {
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
