import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_TOTP_SETUP_ALLOWED_METADATA } from './allow-totp-setup.decorator';
import { totpSetupRequired, unauthorized } from './auth.errors';
import type { AuthenticatedRequest } from './access-token';
import { IS_PUBLIC_METADATA } from './public.decorator';

/**
 * Toda rota exige sessão, menos as `@Public()` (FND-02.6). Fechado por padrão: o escopo
 * `totp_setup` só passa nas rotas `@AllowTotpSetup()` (FND-03.3).
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_METADATA, targets)) return true;
    const { auth } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!auth) throw unauthorized();
    if (auth.scope === 'full') return true;
    if (this.reflector.getAllAndOverride<boolean>(IS_TOTP_SETUP_ALLOWED_METADATA, targets)) return true;
    throw totpSetupRequired();
  }
}
