import { BullModule } from '@nestjs/bullmq';
import { ENV } from '../../config/env.module';
import type { Env } from '../../config/env';

/** Conexão do BullMQ, comum aos três processos. Cada módulo registra as filas que usa. */
export const QueueModule = BullModule.forRootAsync({
  inject: [ENV],
  useFactory: (env: Env) => ({ connection: { url: env.REDIS_URL } }),
});
