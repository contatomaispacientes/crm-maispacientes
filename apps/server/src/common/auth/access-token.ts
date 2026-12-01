import { AgencyRoleEnum, TOKEN_SCOPES, z } from '@crmsociais/shared';
import type { Request } from 'express';

/** Validade do access token (FND-02.1). */
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

/**
 * Conteúdo do access token. Um JWT assinado com a mesma chave para outro fim (ex.: o challenge
 * do TOTP) não tem este formato e é recusado. Não é `strict`: o JWT traz `iat` e `exp`.
 */
export const AccessTokenSchema = z.object({
  sub: z.uuid(),
  agencyId: z.uuid(),
  agencyRole: AgencyRoleEnum,
  scope: z.enum(TOKEN_SCOPES),
});
export type AccessTokenPayload = z.infer<typeof AccessTokenSchema>;

/** `auth` só existe quando o AuthIdentityGuard validou o token. */
export type AuthenticatedRequest = Request & { auth?: AccessTokenPayload };
