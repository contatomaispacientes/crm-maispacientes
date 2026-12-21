import type { AgencyRole, LocationRole } from '@crmsociais/shared';
import { ClsServiceManager } from 'nestjs-cls';

/**
 * Contexto do tenant (ADR-002), guardado no nestjs-cls (AsyncLocalStorage):
 * - requisição HTTP: o middleware do ClsModule abre o contexto; AuthIdentityGuard grava o
 *   usuário, a agência e o papel nela, e o LocationGuard grava a sub-conta;
 * - job: `runInTenant`/`processInTenant` abrem um contexto novo com o tenant do payload.
 * A extensão do Prisma lê daqui e repassa ao Postgres via set_config.
 */
export interface TenantContext {
  agencyId?: string;
  locationId?: string;
  userId?: string;
  /** Só em requisição autenticada; o RLS não usa. */
  agencyRole?: AgencyRole;
  /** Papel efetivo na sub-conta da URL (LocationGuard). */
  locationRole?: LocationRole;
  /** IP de quem chama. Só a auditoria usa, e grava o HMAC (FND-10.3). */
  ip?: string;
  /**
   * Autorização do conector MCP (spec 14): presente só nas chamadas do Claude. A auditoria marca
   * `via: 'mcp'`, o rate limit conta por ela e a aprovação trata quem chama como EDITOR (MCP-03.3).
   */
  mcpAuthorizationId?: string;
}

const KEYS = [
  'agencyId',
  'locationId',
  'userId',
  'agencyRole',
  'locationRole',
  'ip',
  'mcpAuthorizationId',
] as const;

export const tenantContext = {
  /** Tenant atual; vazio fora de requisição/job (o RLS então não deixa passar nenhuma linha). */
  get(): TenantContext {
    const cls = ClsServiceManager.getClsService();
    if (!cls.isActive()) return {};
    const out: TenantContext = {};
    for (const key of KEYS) {
      const value: unknown = cls.get(key);
      if (typeof value === 'string' && value.length > 0) Object.assign(out, { [key]: value });
    }
    return out;
  },

  /** Grava no contexto ativo (guards). Fora de um contexto é erro: o valor se perderia. */
  set(values: TenantContext): void {
    const cls = ClsServiceManager.getClsService();
    if (!cls.isActive()) throw new Error('tenantContext.set fora de um contexto (requisição ou runInTenant)');
    for (const key of KEYS) {
      if (values[key] !== undefined) cls.set(key, values[key]);
    }
  },
};

/**
 * Executa `fn` num contexto novo e isolado com o tenant dado (jobs, scripts, testes).
 * Não herda nada do contexto de quem chamou.
 */
export function runInTenant<T>(
  tenant: { agencyId: string; locationId?: string | null; userId?: string },
  fn: () => Promise<T>,
): Promise<T> {
  const cls = ClsServiceManager.getClsService();
  return cls.run({ ifNested: 'override' }, async () => {
    cls.set('agencyId', tenant.agencyId);
    if (tenant.locationId) cls.set('locationId', tenant.locationId);
    if (tenant.userId) cls.set('userId', tenant.userId);
    return fn();
  });
}
