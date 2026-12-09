import { randomUUID } from 'node:crypto';
import { Module } from '@nestjs/common';
import { ClsModule } from 'nestjs-cls';
import { LoggerModule } from 'nestjs-pino';
import { buildPinoHttpOptions } from '../common/logging/logger';
import type { Env } from '../config/env';
import { ENV, EnvModule } from '../config/env.module';
import { QueueModule } from '../infra/queue/queue.module';
import { QueueShutdownModule } from '../infra/queue/queue-shutdown';
import { RedisModule } from '../infra/redis/redis.module';
import { PrismaModule } from '../prisma/prisma.module';

/** O que os três processos (api, worker, scheduler) compartilham. */
@Module({
  imports: [
    EnvModule,
    LoggerModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: Env) => ({ pinoHttp: buildPinoHttpOptions(env) }),
    }),
    // Contexto por requisição/job: requestId agora; usuário e sub-conta nas tarefas 8 e 13 (ADR-002).
    ClsModule.forRoot({
      global: true,
      middleware: {
        mount: true,
        generateId: true,
        idGenerator: (req: { id?: unknown }) => (typeof req.id === 'string' ? req.id : randomUUID()),
      },
    }),
    RedisModule,
    QueueModule,
    QueueShutdownModule,
    PrismaModule,
  ],
})
export class CoreModule {}
