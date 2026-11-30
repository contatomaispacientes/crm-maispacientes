import { Prisma, type PrismaClient } from '../generated/prisma/client';
import { tenantContext } from '../common/tenant/tenant-context';

/**
 * Extensão de tenant (ADR-002): toda operação — de modelo ou SQL cru — roda numa transação
 * curta que primeiro faz `set_config('app.agency_id' / 'app.location_id', ..., true)` com o
 * tenant do contexto. O `true` deixa o valor local à transação: nada vaza para a próxima
 * operação do pool. Sem contexto, os valores são '' e o RLS não deixa passar nenhuma linha.
 * Valores sempre como parâmetro do template tag, nunca concatenados (ADR-004).
 */
export function withTenant(base: PrismaClient) {
  return base.$extends({
    name: 'tenant',
    query: {
      async $allOperations({ args, query }) {
        const { agencyId = '', locationId = '' } = tenantContext.get();
        const [, , result] = await base.$transaction([
          base.$executeRaw`SELECT set_config('app.agency_id', ${agencyId}, true)`,
          base.$executeRaw`SELECT set_config('app.location_id', ${locationId}, true)`,
          query(args) as Prisma.PrismaPromise<unknown>,
        ]);
        return result;
      },
    },
  });
}

export type TenantClient = ReturnType<typeof withTenant>;
