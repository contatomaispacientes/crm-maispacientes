import type { McpAuthorizationDto } from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { authorizationNotFound } from './mcp-auth.errors';
import { revokeMcpAuthorizations } from './mcp-revocation';

/** Conexões do Claude da agência (MCP-01.7), em Agência → Integrações. */
@Injectable()
export class McpAuthorizationsService {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
  ) {}

  /** As ativas. O RLS já limita à agência; o filtro explícito é a segunda barreira. */
  async list(agencyId: string): Promise<McpAuthorizationDto[]> {
    const rows = await this.prisma.db.mcpAuthorization.findMany({
      where: { agencyId, revokedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      select: {
        id: true,
        createdAt: true,
        lastUsedAt: true,
        client: { select: { clientName: true } },
        user: { select: { id: true, name: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      clientName: row.client.clientName,
      authorizedBy: { id: row.user.id, name: row.user.name },
      createdAt: row.createdAt.toISOString(),
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    }));
  }

  /** "Revogar": os tokens daquela conexão deixam de valer na hora; as outras seguem. */
  async revoke(auth: AccessTokenPayload, id: string): Promise<void> {
    await this.prisma.tenantTransaction(async (tx) => {
      const row = await tx.mcpAuthorization.findFirst({
        where: { id, agencyId: auth.agencyId, revokedAt: null },
        select: { id: true },
      });
      if (!row) throw authorizationNotFound();
      await revokeMcpAuthorizations(tx, this.audit, [row.id], 'revoked_by_user');
    });
  }
}
