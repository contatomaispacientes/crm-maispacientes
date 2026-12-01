import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { tenantContext } from '../tenant/tenant-context';
import { AccessTokenSchema, type AccessTokenPayload, type AuthenticatedRequest } from './access-token';

/**
 * Primeiro guard: só identifica quem chama e grava no contexto. Nunca recusa: quem recusa é o
 * JwtAuthGuard, que roda depois do rate limit. Assim o limite sabe se há usuário e a chamada
 * sem token (ou com token inválido) a uma rota protegida também é contada (FND-07.1).
 */
@Injectable()
export class AuthIdentityGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    // O IP vale para toda requisição, com ou sem sessão: a auditoria do login precisa dele.
    tenantContext.set({ ip: request.ip });
    const auth = await this.verify(request.headers.authorization);
    if (auth) {
      request.auth = auth;
      tenantContext.set({ userId: auth.sub, agencyId: auth.agencyId, agencyRole: auth.agencyRole });
    }
    return true;
  }

  private async verify(header: string | undefined): Promise<AccessTokenPayload | undefined> {
    const [scheme, token] = header?.split(' ') ?? [];
    if (scheme !== 'Bearer' || !token) return undefined;
    try {
      const parsed = AccessTokenSchema.safeParse(await this.jwt.verifyAsync<object>(token));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }
}
