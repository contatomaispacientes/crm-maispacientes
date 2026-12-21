import { MCP_LAST_USED_THROTTLE_MS, MCP_TOKEN_PREFIX } from '@crmsociais/shared';
import { Inject, Injectable } from '@nestjs/common';
import { hmacHex } from '../../common/security/hmac';
import { runInTenant } from '../../common/tenant/tenant-context';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { AppPrismaService } from '../../prisma/app-prisma.service';

/** Quem o token de acesso do conector representa (spec 14, seção 3.3). */
export interface McpTokenIdentity {
  authorizationId: string;
  userId: string;
  agencyId: string;
}

/**
 * Contrato do `McpTokenService.verify` do módulo `mcp-auth` (tarefa 3): `null` para token
 * desconhecido, vencido, de renovação, de autorização revogada, ou de quem já não é OWNER/ADMIN
 * ativo (MCP-01.6).
 */
export interface McpTokenVerifier {
  verify(token: string): Promise<McpTokenIdentity | null>;
}

export const MCP_TOKEN_VERIFIER = Symbol('MCP_TOKEN_VERIFIER');

/** HMAC guardado no lugar do token (MCP-01.6); o prefixo separa este uso da chave dos outros. */
export function mcpTokenHash(token: string, secret: string): string {
  return hmacHex(`mcp:${token}`, secret);
}

/**
 * Verificador provisório, lendo o banco direto, até o `McpTokenService` do `mcp-auth` entrar no
 * lugar (mesmo contrato). O token é achado pelo HMAC (classe Sistema, sem tenant); a autorização
 * (classe Agência, RLS) é lida no contexto da agência do token.
 */
@Injectable()
export class DbMcpTokenVerifier implements McpTokenVerifier {
  constructor(
    private readonly prisma: AppPrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async verify(token: string): Promise<McpTokenIdentity | null> {
    // `crm_mcpr_` (renovação) não começa com `crm_mcp_`: só o token de acesso passa daqui.
    if (!token.startsWith(MCP_TOKEN_PREFIX.ACCESS)) return null;
    const now = new Date();
    const row = await this.prisma.db.mcpToken.findUnique({
      where: { tokenHash: mcpTokenHash(token, this.env.HASH_SECRET) },
      select: { authorizationId: true, agencyId: true, kind: true, expiresAt: true },
    });
    if (!row || row.kind !== 'ACCESS' || row.expiresAt <= now) return null;
    return runInTenant({ agencyId: row.agencyId }, async () => {
      const authorization = await this.prisma.db.mcpAuthorization.findFirst({
        where: { id: row.authorizationId, agencyId: row.agencyId, revokedAt: null },
        select: { id: true, userId: true, lastUsedAt: true },
      });
      if (!authorization) return null;
      const user = await this.prisma.db.user.findFirst({
        where: { id: authorization.userId, agencyId: row.agencyId, active: true },
        select: { agencyRole: true },
      });
      if (!user || (user.agencyRole !== 'OWNER' && user.agencyRole !== 'ADMIN')) return null;
      if (
        !authorization.lastUsedAt ||
        now.getTime() - authorization.lastUsedAt.getTime() >= MCP_LAST_USED_THROTTLE_MS
      ) {
        await this.prisma.db.mcpAuthorization.updateMany({
          where: { id: authorization.id, agencyId: row.agencyId },
          data: { lastUsedAt: now },
        });
      }
      return { authorizationId: authorization.id, userId: authorization.userId, agencyId: row.agencyId };
    });
  }
}
