import { Global, Module } from '@nestjs/common';
import { parseEnv } from './env';

/** Token do ambiente validado. Os entrypoints já validaram antes de subir (loadEnvOrExit). */
export const ENV = Symbol('ENV');

@Global()
@Module({
  providers: [{ provide: ENV, useFactory: () => parseEnv(process.env) }],
  exports: [ENV],
})
export class EnvModule {}
