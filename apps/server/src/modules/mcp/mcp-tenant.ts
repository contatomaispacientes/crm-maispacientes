import {
  type AgencyRole,
  type ApprovalMode,
  can,
  effectiveLocationRole,
  type LocationRole,
  mcpAllows,
  type Permission,
} from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import { runInTenant, tenantContext } from '../../common/tenant/tenant-context';
import { AppPrismaService } from '../../prisma/app-prisma.service';
import { McpToolFailure } from './mcp-errors';
import type { McpTokenIdentity } from '../mcp-auth/mcp-token.service';

/** A sub-conta da chamada, já conferida (MCP-05.1). */
export interface McpLocation {
  id: string;
  name: string;
  timezone: string;
  approvalMode: ApprovalMode;
}

export interface McpCall {
  identity: McpTokenIdentity;
  /** IP de quem chama (a auditoria grava só o HMAC). */
  ip?: string;
}

/** O papel de quem autorizou, cortado pelo teto do conector (MCP-05.2). */
export function mcpCan(
  role: { agencyRole: AgencyRole; locationRole?: LocationRole },
  permission: Permission,
) {
  return mcpAllows(permission) && can(role, permission);
}

/**
 * `McpTenant.enter` (seção 3.5): a mesma conferência do `LocationGuard` para a sub-conta pedida
 * (sub-conta da agência da autorização, ativa, que quem autorizou alcança) e o papel efetivo; com
 * isso, roda `fn` num contexto novo com agência, sub-conta, usuário, papel e a autorização (CLS +
 * RLS). Arquivada, inexistente ou de outra agência: o mesmo `LOCATION_NOT_FOUND`.
 */
@Injectable()
export class McpTenant {
  constructor(private readonly prisma: AppPrismaService) {}

  /** Só a agência (listar sub-contas), com o papel de quem autorizou. */
  async agency<T>(call: McpCall, fn: (agencyRole: AgencyRole) => Promise<T>): Promise<T> {
    const { identity } = call;
    return runInTenant({ agencyId: identity.agencyId, userId: identity.userId }, async () => {
      const agencyRole = await this.agencyRoleOf(identity);
      tenantContext.set({ agencyRole, mcpAuthorizationId: identity.authorizationId, ip: call.ip });
      return fn(agencyRole);
    });
  }

  async enter<T>(
    call: McpCall,
    locationId: string,
    permission: Permission | null,
    fn: (location: McpLocation, role: { agencyRole: AgencyRole; locationRole: LocationRole }) => Promise<T>,
  ): Promise<T> {
    const { identity } = call;
    const id = locationId.toLowerCase();
    // Primeiro só com a agência: o RLS já esconde as sub-contas das outras.
    const found = await runInTenant({ agencyId: identity.agencyId, userId: identity.userId }, async () => {
      const agencyRole = await this.agencyRoleOf(identity);
      const location = await this.prisma.db.location.findFirst({
        where: { id, agencyId: identity.agencyId },
        select: {
          id: true,
          name: true,
          timezone: true,
          status: true,
          approvalMode: true,
          members: { where: { userId: identity.userId }, select: { role: true } },
        },
      });
      return { agencyRole, location };
    });
    const { agencyRole, location } = found;
    // A conexão vale para as sub-contas ativas (MCP-05.1): arquivada é "não encontrada".
    if (!location || location.status !== 'ACTIVE')
      throw McpToolFailure.of('LOCATION_NOT_FOUND', 'subconta_id');
    const locationRole = effectiveLocationRole(agencyRole, location.members[0]?.role);
    if (!locationRole) throw McpToolFailure.of('LOCATION_NOT_FOUND', 'subconta_id');
    const role = { agencyRole, locationRole };
    if (permission && !mcpCan(role, permission)) throw McpToolFailure.of('FORBIDDEN');

    return runInTenant({ agencyId: identity.agencyId, locationId: id, userId: identity.userId }, () => {
      tenantContext.set({
        agencyRole,
        locationRole,
        mcpAuthorizationId: identity.authorizationId,
        ip: call.ip,
      });
      const { members: _members, status: _status, ...rest } = location;
      return fn(rest, role);
    });
  }

  /** `users` não tem RLS (classe Sistema): sempre filtrado pela agência. */
  private async agencyRoleOf(identity: McpTokenIdentity): Promise<AgencyRole> {
    const user = await this.prisma.db.user.findFirst({
      where: { id: identity.userId, agencyId: identity.agencyId, active: true },
      select: { agencyRole: true },
    });
    // O verificador já recusou quem não é OWNER/ADMIN ativo; aqui é a segunda barreira.
    if (!user || (user.agencyRole !== 'OWNER' && user.agencyRole !== 'ADMIN')) {
      throw McpToolFailure.of('FORBIDDEN');
    }
    return user.agencyRole;
  }
}
