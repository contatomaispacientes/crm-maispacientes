import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import type { Env } from '../config/env';
import { ApiModule } from './api.module';
import { configureApi } from './configure-api';
import { SchedulerModule } from './scheduler.module';
import { WorkerModule } from './worker.module';

/** Cria a api pronta para `listen()` (o body-parser padrão do Nest sai: limite próprio de 1 MB). */
export async function createApi(env: Env): Promise<INestApplication> {
  const app = await NestFactory.create(ApiModule, { bufferLogs: true, bodyParser: false });
  configureApi(app, env);
  return app;
}

async function createContext(module: unknown, name: string): Promise<INestApplicationContext> {
  const app = await NestFactory.createApplicationContext(module as never, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  await app.init();
  app.get(Logger).log(`${name} pronto`);
  return app;
}

export const createWorker = () => createContext(WorkerModule, 'worker');
export const createScheduler = () => createContext(SchedulerModule, 'scheduler');
