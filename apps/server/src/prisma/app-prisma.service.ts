import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import type { Env } from '../config/env';
import { ENV } from '../config/env.module';
import { tenantContext } from '../common/tenant/tenant-context';
import { type Prisma, PrismaClient } from '../generated/prisma/client';
import { type TenantClient, withTenant } from './tenant-extension';

/** Cliente de transação interativa (já com o tenant aplicado). */
export type TenantTx = Prisma.TransactionClient;

/**
 * Cliente Prisma da aplicação: role `crm_app`, sujeito ao RLS (ADR-002). Usado pela api e pelo
 * worker. Para uma operação, `db.<modelo>...`; para várias atômicas, `tenantTransaction(tx => ...)`
 * usando SEMPRE o `tx` recebido (o `db` dentro do callback abriria outra transação).
 */
@Injectable()
export class AppPrismaService implements OnModuleDestroy {
  private readonly base: PrismaClient;
  readonly db: TenantClient;

  constructor(@Inject(ENV) env: Pick<Env, 'DATABASE_URL'>) {
    this.base = new PrismaClient({ adapter: new PrismaPg({ connectionString: env.DATABASE_URL }) });
    this.db = withTenant(this.base);
  }

  /** `options`: prazos da transação interativa (padrão do Prisma: 2 s para abrir, 5 s no total). */
  tenantTransaction<T>(
    fn: (tx: TenantTx) => Promise<T>,
    options?: { maxWait?: number; timeout?: number },
  ): Promise<T> {
    const { agencyId = '', locationId = '' } = tenantContext.get();
    return this.base.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.agency_id', ${agencyId}, true)`;
      await tx.$executeRaw`SELECT set_config('app.location_id', ${locationId}, true)`;
      return fn(tx);
    }, options);
  }

  async onModuleDestroy() {
    await this.base.$disconnect();
  }
}
