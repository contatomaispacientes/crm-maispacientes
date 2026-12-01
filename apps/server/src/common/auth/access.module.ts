import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtAuthGuard } from './jwt-auth.guard';

/** Recusa quem não tem sessão. Importar DEPOIS do ThrottlingModule. */
@Module({ providers: [{ provide: APP_GUARD, useClass: JwtAuthGuard }] })
export class AccessModule {}
