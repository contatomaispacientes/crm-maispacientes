import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import type { Env } from '../config/env';
import { ENV } from '../config/env.module';
import { PrismaClient } from '../generated/prisma/client';

/**
 * Cliente de sistema: role `crm_system` (BYPASSRLS, só leitura). Enxerga todas as sub-contas.
 * Só pode ser importado em modules/scheduling e modules/health — regra de lint (FND-06.6).
 * O scheduler lê o mínimo (ids, horários) e enfileira jobs com o tenant; o processamento
 * volta ao cliente da aplicação, com RLS.
 */
@Injectable()
export class SystemPrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(@Inject(ENV) env: Pick<Env, 'DATABASE_SYSTEM_URL'>) {
    super({ adapter: new PrismaPg({ connectionString: env.DATABASE_SYSTEM_URL, max: 3 }) });
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
