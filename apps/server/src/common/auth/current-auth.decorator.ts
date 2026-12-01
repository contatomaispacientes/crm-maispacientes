import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { unauthorized } from './auth.errors';
import type { AccessTokenPayload, AuthenticatedRequest } from './access-token';

/** A sessão da requisição: `@CurrentAuth() auth: AccessTokenPayload`. Só em rota protegida. */
export const CurrentAuth = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AccessTokenPayload => {
    const { auth } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!auth) throw unauthorized();
    return auth;
  },
);
