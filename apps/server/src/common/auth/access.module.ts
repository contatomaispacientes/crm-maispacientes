import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { LocationGuard } from '../tenant/location.guard';
import { JwtAuthGuard } from './jwt-auth.guard';
import { PermissionsGuard } from './permissions.guard';

/**
 * Recusa quem não tem sessão (401), quem não alcança a sub-conta da URL (404) e quem não tem a
 * permissão da rota (403). A ordem dos providers é a ordem em que rodam. Importar DEPOIS do
 * ThrottlingModule.
 */
@Module({
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: LocationGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AccessModule {}
