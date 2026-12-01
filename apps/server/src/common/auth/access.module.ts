import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtAuthGuard } from './jwt-auth.guard';
import { PermissionsGuard } from './permissions.guard';

/**
 * Recusa quem não tem sessão (401) e quem não tem a permissão da rota (403). A ordem dos
 * providers é a ordem em que rodam. Importar DEPOIS do ThrottlingModule.
 */
@Module({
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AccessModule {}
