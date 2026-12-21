import type { AgencyRole } from '@crmsociais/shared';
import type { TenantTx } from '../../prisma/app-prisma.service';
import type { AuditService } from '../audit/audit.service';

/** Por que a conexão caiu (vai em `data.reason` da auditoria `mcp.revoked`). */
export type McpRevokeReason =
  | 'revoked_by_user'
  | 'revoke_endpoint'
  | 'token_reuse'
  | 'user_deactivated'
  | 'user_demoted'
  | 'user_ineligible';

/** Quem pode manter uma conexão do Claude: ativo e ainda OWNER ou ADMIN (MCP-01.3, MCP-01.6). */
export const canHoldMcpConnection = (user: { active: boolean; agencyRole: AgencyRole }) =>
  user.active && (user.agencyRole === 'OWNER' || user.agencyRole === 'ADMIN');

/**
 * Revoga as autorizações dadas e apaga os códigos e tokens delas, na transação de quem chama
 * (a agência já no contexto: `mcp_authorizations` tem RLS). Os tokens deixam de valer na hora.
 */
export async function revokeMcpAuthorizations(
  tx: TenantTx,
  audit: AuditService,
  ids: string[],
  reason: McpRevokeReason,
  options: { system?: boolean } = {},
): Promise<number> {
  if (ids.length === 0) return 0;
  const { count } = await tx.mcpAuthorization.updateMany({
    where: { id: { in: ids }, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  await tx.mcpToken.deleteMany({ where: { authorizationId: { in: ids } } });
  await tx.mcpAuthCode.deleteMany({ where: { authorizationId: { in: ids } } });
  for (const id of ids) {
    await audit.record(
      {
        action: 'mcp.revoked',
        entity: 'mcp_authorization',
        entityId: id,
        data: { reason },
        system: options.system,
      },
      tx,
    );
  }
  return count;
}

/** MCP-01.6: ao desativar quem autorizou ou rebaixá-lo a MEMBER (UsersService). */
export async function revokeMcpAuthorizationsOfUser(
  tx: TenantTx,
  audit: AuditService,
  userId: string,
  reason: Extract<McpRevokeReason, 'user_deactivated' | 'user_demoted'>,
): Promise<number> {
  const active = await tx.mcpAuthorization.findMany({
    where: { userId, revokedAt: null },
    select: { id: true },
  });
  return revokeMcpAuthorizations(
    tx,
    audit,
    active.map((row) => row.id),
    reason,
  );
}
