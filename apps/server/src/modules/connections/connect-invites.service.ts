import type {
  ConnectInviteCreateInput,
  ConnectInviteCreated,
  ConnectInviteDto,
  ConnectInviteListQuery,
  Paginated,
} from '@crmsociais/shared';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { tenantContext } from '../../common/tenant/tenant-context';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import type { Prisma } from '../../generated/prisma/client';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { buildInviteToken } from './connect-invite-token';

const DAY_MS = 86_400_000;

const INVITE_SELECT = {
  id: true,
  platforms: true,
  createdAt: true,
  expiresAt: true,
  revokedAt: true,
  creator: { select: { name: true } },
  _count: { select: { accounts: true } },
} satisfies Prisma.SocialConnectInviteSelect;

type InviteRow = Prisma.SocialConnectInviteGetPayload<{ select: typeof INVITE_SELECT }>;

/** Regra 9.5: revogado → `REVOKED`; vencido → `EXPIRED`; senão `ACTIVE`. */
function toDto(row: InviteRow, now: Date): ConnectInviteDto {
  return {
    id: row.id,
    platforms: row.platforms,
    createdBy: { name: row.creator.name },
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    status: row.revokedAt ? 'REVOKED' : row.expiresAt <= now ? 'EXPIRED' : 'ACTIVE',
    // CON-09.3: contas com `connected_via_invite_id` igual ao convite.
    accountsConnected: row._count.accounts,
  };
}

/** Convites ao cliente, parte autenticada (CON-09). As rotas públicas ficam na tarefa 13. */
@Injectable()
export class ConnectInvitesService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** CON-09.1, 09.2, 09.6: o link completo só existe nesta resposta; no banco, só o hash do segredo. */
  async create(
    locationId: string,
    userId: string,
    input: ConnectInviteCreateInput,
    now = new Date(),
  ): Promise<ConnectInviteCreated> {
    const { token, secretHash } = buildInviteToken(tenantContext.get().agencyId!, locationId);
    const invite = await this.prisma.tenantTransaction(async (tx) => {
      const row = await tx.socialConnectInvite.create({
        data: {
          locationId,
          tokenHash: secretHash,
          platforms: input.platforms,
          expiresAt: new Date(now.getTime() + input.validityDays * DAY_MS),
          createdBy: userId,
        },
        select: INVITE_SELECT,
      });
      await this.audit.record(
        {
          action: 'connect_invite.created',
          entity: 'connect_invite',
          entityId: row.id,
          data: {
            platforms: row.platforms,
            validityDays: input.validityDays,
            expiresAt: row.expiresAt.toISOString(),
            actor: 'user',
          },
        },
        tx,
      );
      return row;
    });
    // O fragmento não vai ao servidor nem ao `Referer` (design, Regra 9.1).
    return { invite: toDto(invite, now), url: `${this.env.APP_URL}/conectar#token=${token}` };
  }

  /** CON-09.3: mais recentes primeiro. */
  async list(
    locationId: string,
    { page, pageSize }: ConnectInviteListQuery,
    now = new Date(),
  ): Promise<Paginated<ConnectInviteDto>> {
    const where = { locationId };
    const [rows, total] = await Promise.all([
      this.prisma.db.socialConnectInvite.findMany({
        where,
        select: INVITE_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.db.socialConnectInvite.count({ where }),
    ]);
    return { items: rows.map((row) => toDto(row, now)), page, pageSize, total };
  }

  /** CON-09.4: vale na hora. Idempotente: o segundo pedido não muda nada nem audita de novo. */
  async revoke(
    locationId: string,
    userId: string,
    inviteId: string,
    now = new Date(),
  ): Promise<ConnectInviteDto> {
    const row = await this.prisma.tenantTransaction(async (tx) => {
      const claimed = await tx.socialConnectInvite.updateMany({
        where: { id: inviteId, locationId, revokedAt: null },
        data: { revokedAt: now, revokedBy: userId },
      });
      const invite = await tx.socialConnectInvite.findFirst({
        where: { id: inviteId, locationId },
        select: INVITE_SELECT,
      });
      if (!invite) throw new NotFoundException();
      if (claimed.count === 1) {
        await this.audit.record(
          {
            action: 'connect_invite.revoked',
            entity: 'connect_invite',
            entityId: invite.id,
            data: { platforms: invite.platforms, actor: 'user' },
          },
          tx,
        );
      }
      return invite;
    });
    return toDto(row, now);
  }
}
