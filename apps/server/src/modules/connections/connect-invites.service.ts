import {
  type ConnectInviteCreateInput,
  type ConnectInviteCreated,
  type ConnectInviteDto,
  type ConnectInviteListQuery,
  type GrantCandidates,
  INVITE_CAPABILITIES,
  type OAuthStartResult,
  type Paginated,
  PROVIDER_PLATFORMS,
  type PublicConnectedAccount,
  type PublicInvite,
  type SocialAuthProvider,
  type SocialPlatform,
} from '@crmsociais/shared';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { runInTenant, tenantContext } from '../../common/tenant/tenant-context';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import type { Prisma } from '../../generated/prisma/client';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { buildInviteToken, hashInviteSecret, parseInviteToken } from './connect-invite-token';
import { inviteInvalid, platformNotInInvite } from './connections.errors';
import { OAuthFlowService } from './oauth-flow.service';
import { SelectionService } from './selection.service';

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

/** Convite aberto pelo token, válido no momento da leitura (design, Regra 9.2). */
interface OpenInvite {
  id: string;
  locationId: string;
  platforms: SocialPlatform[];
  expiresAt: Date;
  agencyName: string;
  locationName: string;
}

const servesInvite = (provider: SocialAuthProvider, platforms: SocialPlatform[]) =>
  PROVIDER_PLATFORMS[provider].some((platform) => platforms.includes(platform));

/** Convites ao cliente: a parte da sub-conta (CON-09) e a página pública (CON-10). */
@Injectable()
export class ConnectInvitesService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
    private readonly flow: OAuthFlowService,
    private readonly selection: SelectionService,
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

  /** CON-10.1, CON-10.3: só nomes, redes, provedores que atendem o convite e a validade. */
  inspect(token: string): Promise<PublicInvite> {
    return this.withInvite(token, async (invite) => ({
      agencyName: invite.agencyName,
      locationName: invite.locationName,
      platforms: invite.platforms,
      providers: this.flow
        .availability()
        .filter(({ provider, configured }) => configured && servesInvite(provider, invite.platforms))
        .map(({ provider }) => provider),
      capabilities: [...INVITE_CAPABILITIES],
      expiresAt: invite.expiresAt.toISOString(),
    }));
  }

  /** CON-10.2, CON-11.1: o fluxo de CON-01 com o convite como ator. */
  startOAuth(token: string, provider: SocialAuthProvider): Promise<OAuthStartResult> {
    return this.withInvite(token, async (invite) => {
      if (!servesInvite(provider, invite.platforms)) throw platformNotInInvite();
      return this.flow.startForInvite(invite.locationId, invite.id, invite.platforms, provider);
    });
  }

  /** CON-10.2, CON-11.3: só o grant que este convite iniciou; outra sub-conta nunca aparece pelo nome. */
  candidates(token: string, grantId: string): Promise<GrantCandidates> {
    return this.withInvite(token, (invite) =>
      this.selection.candidates(invite.locationId, { inviteId: invite.id }, grantId),
    );
  }

  /** CON-10.2, CON-10.5, CON-10.6: grava na sub-conta do convite e devolve só rede, tipo e nome. */
  confirm(token: string, grantId: string, externalIds: string[]): Promise<PublicConnectedAccount[]> {
    return this.withInvite(token, async (invite) => {
      const accounts = await this.selection.confirm(
        invite.locationId,
        { inviteId: invite.id },
        grantId,
        externalIds,
      );
      return accounts.map(({ platform, type, name }) => ({ platform, type, name }));
    });
  }

  /**
   * Regra 9.2: abre o contexto com a agência e a sub-conta do próprio token e procura o hash sob o
   * RLS. Ids trocados não acham nada. Inexistente, vencido, revogado ou sub-conta arquivada dão o
   * mesmo `INVITE_INVALID` (CON-10.4). O ator é o convite: nenhum usuário entra no contexto.
   */
  private async withInvite<T>(token: string, fn: (invite: OpenInvite) => Promise<T>): Promise<T> {
    const parts = parseInviteToken(token);
    if (!parts) throw inviteInvalid();
    const { ip } = tenantContext.get();
    return runInTenant({ agencyId: parts.agencyId, locationId: parts.locationId }, async () => {
      if (ip) tenantContext.set({ ip });
      const db = this.prisma.db;
      const [invite, location] = await Promise.all([
        db.socialConnectInvite.findFirst({
          where: { tokenHash: hashInviteSecret(parts.secret), locationId: parts.locationId },
          select: { id: true, platforms: true, expiresAt: true, revokedAt: true },
        }),
        db.location.findFirst({
          where: { id: parts.locationId, agencyId: parts.agencyId, status: 'ACTIVE' },
          select: { name: true, agency: { select: { name: true } } },
        }),
      ]);
      if (!invite || !location || invite.revokedAt || invite.expiresAt <= new Date()) throw inviteInvalid();
      return fn({
        id: invite.id,
        locationId: parts.locationId,
        platforms: invite.platforms,
        expiresAt: invite.expiresAt,
        agencyName: location.agency.name,
        locationName: location.name,
      });
    });
  }
}
