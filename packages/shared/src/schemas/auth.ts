import type { AgencyRole } from '../enums.js';
import { z } from '../zod.js';
import { PASSWORD_MAX } from '../password.js';
import { EmailSchema } from './common.js';

export const LoginSchema = z.strictObject({
  email: EmailSchema,
  password: z.string().min(1).max(PASSWORD_MAX),
});
export type LoginInput = z.infer<typeof LoginSchema>;

export const TotpCodeSchema = z.strictObject({ code: z.string().regex(/^\d{6}$/) });
export type TotpCodeInput = z.infer<typeof TotpCodeSchema>;

export const TotpLoginSchema = z.strictObject({
  challengeToken: z.string().min(20).max(2000),
  code: z.string().regex(/^\d{6}$/),
});
export type TotpLoginInput = z.infer<typeof TotpLoginSchema>;

/** Token de convite: 32 bytes em base64url sem preenchimento = 43 caracteres. */
const InviteToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const InviteTokenSchema = z.strictObject({ token: InviteToken });
export type InviteTokenInput = z.infer<typeof InviteTokenSchema>;

/** A política (FND-05.10) depende do e-mail do convite: a API aplica validatePassword depois. */
export const InviteAcceptSchema = z.strictObject({
  token: InviteToken,
  password: z.string().max(PASSWORD_MAX),
});
export type InviteAcceptInput = z.infer<typeof InviteAcceptSchema>;

// Respostas das rotas de auth: o mesmo contrato na api e no front.

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  agencyRole: AgencyRole;
}

export interface SessionResponse {
  accessToken: string;
  user: AuthUser;
}

export interface RefreshResponse {
  accessToken: string;
}

export interface MeResponse {
  user: AuthUser;
  agencyRole: AgencyRole;
  totpEnabled: boolean;
  /** O papel exige as duas etapas (FND-03.3). */
  totpRequired: boolean;
}
