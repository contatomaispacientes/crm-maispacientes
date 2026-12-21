import { MCP_LAST_USED_THROTTLE_MS } from '@crmsociais/shared';
import { Inject, Injectable } from '@nestjs/common';
import { runInTenant } from '../../common/tenant/tenant-context';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { canHoldMcpConnection } from './mcp-revocation';
import { mcpTokenHash, mcpTokenKindOf } from './mcp-secrets';

/** Quem chama `/api/mcp` com um token de acesso válido. */
export interface McpTokenIdentity {
  authorizationId: string;
  userId: string;
  agencyId: string;
}

/**
 * Resource server do conector (seção 3.3, MCP-01.6): confere o token de acesso do `/api/mcp`.
 * Contrato usado pelo `McpTokenGuard` (modules/mcp).
 */
@Injectable()
export class McpTokenService {
  constructor(
    private readonly prisma: AppPrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * `null` quando o token não é um de acesso emitido aqui, venceu, a autorização foi revogada,
   * ou quem autorizou foi desativado ou deixou de ser OWNER ou ADMIN. O `resource` foi conferido
   * na emissão (o token só sai para o endereço do conector) e não é gravado à parte. Atualiza o
   * `last_used_at` da autorização no máximo uma vez por minuto.
   */
  async verify(token: string): Promise<McpTokenIdentity | null> {
    if (typeof token !== 'string' || mcpTokenKindOf(token) !== 'ACCESS') return null;
    // `mcp_tokens` é classe Sistema: achado pelo HMAC antes de saber a agência.
    const row = await this.prisma.db.mcpToken.findUnique({
      where: { tokenHash: mcpTokenHash(token, this.env.HASH_SECRET) },
      select: { kind: true, authorizationId: true, agencyId: true, expiresAt: true },
    });
    const now = new Date();
    if (!row || row.kind !== 'ACCESS' || row.expiresAt <= now) return null;

    // `mcp_authorizations` tem RLS: a leitura roda no contexto da agência do token.
    return runInTenant({ agencyId: row.agencyId }, async () => {
      const authorization = await this.prisma.db.mcpAuthorization.findFirst({
        where: { id: row.authorizationId, agencyId: row.agencyId, revokedAt: null },
        select: { id: true, userId: true, lastUsedAt: true },
      });
      if (!authorization) return null;
      const user = await this.prisma.db.user.findFirst({
        where: { id: authorization.userId, agencyId: row.agencyId },
        select: { active: true, agencyRole: true },
      });
      if (!user || !canHoldMcpConnection(user)) return null;

      const stale = new Date(now.getTime() - MCP_LAST_USED_THROTTLE_MS);
      if (!authorization.lastUsedAt || authorization.lastUsedAt < stale) {
        // Condicional: duas chamadas juntas gravam uma vez só.
        await this.prisma.db.mcpAuthorization.updateMany({
          where: {
            id: authorization.id,
            OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: stale } }],
          },
          data: { lastUsedAt: now },
        });
      }
      return { authorizationId: authorization.id, userId: authorization.userId, agencyId: row.agencyId };
    });
  }
}
