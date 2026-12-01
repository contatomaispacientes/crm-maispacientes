import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { unauthorized } from './auth.errors';
import type { AuthenticatedRequest } from './access-token';
import { IS_PUBLIC_METADATA } from './public.decorator';

/**
 * Toda rota exige sessão, menos as `@Public()` (FND-02.6). Fechado por padrão. O escopo
 * `totp_setup` é recusado aqui até a tarefa 9 liberar as rotas de configuração (FND-03.3).
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_METADATA, targets)) return true;
    const { auth } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (auth?.scope !== 'full') throw unauthorized();
    return true;
  }
}
