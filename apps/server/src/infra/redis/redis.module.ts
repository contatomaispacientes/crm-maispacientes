import { Global, Inject, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import Redis from 'ioredis';
import { ENV } from '../../config/env.module';
import type { Env } from '../../config/env';

/** Conexão Redis de uso geral (health; rate limit na tarefa 7). O BullMQ abre as próprias. */
export const REDIS = Symbol('REDIS');

/**
 * Resolve quando a conexão estiver pronta. Com a fila offline desligada, um comando enviado
 * antes disso falha na hora; quem precisa do Redis espera aqui, limitado pelo próprio prazo.
 */
export function whenRedisReady(client: Redis): Promise<void> {
  if (client.status === 'ready') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onReady = () => {
      client.off('end', onEnd);
      resolve();
    };
    const onEnd = () => {
      client.off('ready', onReady);
      reject(new Error('conexão Redis encerrada'));
    };
    client.once('ready', onReady);
    client.once('end', onEnd);
  });
}

@Global()
@Module({
  providers: [
    {
      provide: REDIS,
      inject: [ENV],
      useFactory: (env: Env) => {
        const logger = new Logger('Redis');
        const client = new Redis(env.REDIS_URL, {
          // Sem fila offline: com o Redis fora, o comando falha na hora (health 503, rate limit fail-closed).
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
          connectTimeout: 2_000,
        });
        let lastWarn = 0;
        client.on('error', (error) => {
          // Sem a URL (pode ter senha) e no máximo um aviso a cada 30 s.
          if (Date.now() - lastWarn > 30_000) {
            lastWarn = Date.now();
            logger.warn(`Redis indisponível: ${error.message}`);
          }
        });
        return client;
      },
    },
  ],
  exports: [REDIS],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async onApplicationShutdown() {
    if (this.redis.status !== 'end') this.redis.disconnect();
  }
}
