import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { ACCESS_TOKEN_TTL_SECONDS } from './access-token';
import { AuthIdentityGuard } from './auth-identity.guard';

/** JWT da api e identificação de quem chama. Importar ANTES do ThrottlingModule. */
@Module({
  imports: [
    JwtModule.registerAsync({
      global: true,
      inject: [ENV],
      useFactory: (env: Env) => ({
        secret: env.JWT_SECRET,
        signOptions: { algorithm: 'HS256', expiresIn: ACCESS_TOKEN_TTL_SECONDS },
        verifyOptions: { algorithms: ['HS256'] },
      }),
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: AuthIdentityGuard }],
})
export class IdentityModule {}
