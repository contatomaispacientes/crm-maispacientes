import type {
  AuthUser,
  InviteAcceptInput,
  InviteInspectResponse,
  LoginInput,
  LoginResponse,
  MeResponse,
  SessionResponse,
  TotpCodeInput,
  TotpLoginInput,
  TotpSetupResponse,
  TotpSetupStepResponse,
} from '@crmsociais/shared';
import { get, post } from './api';
import { parse, send } from './http';

/**
 * Rotas públicas: sem Bearer e fora do `api()`, porque aqui um 401 é senha ou código errado, não
 * sessão vencida.
 */
async function publicPost<T>(path: string, body: unknown): Promise<T> {
  return parse<T>(await send(path, { method: 'POST', body }, null));
}

export type LoginOutcome =
  Exclude<LoginResponse, TotpSetupStepResponse> | (TotpSetupStepResponse & { user: AuthUser });

/** A etapa de configuração devolve só o token: o usuário vem de `/auth/me` com ele. */
async function login(input: LoginInput): Promise<LoginOutcome> {
  const result = await publicPost<LoginResponse>('/auth/login', input);
  if (!('step' in result) || result.step !== 'TOTP_SETUP') return result;
  const me = await parse<MeResponse>(await send('/auth/me', {}, result.accessToken));
  return { ...result, user: me.user };
}

export const authApi = {
  login,
  loginTotp: (input: TotpLoginInput) => publicPost<SessionResponse>('/auth/login/totp', input),
  inspectInvite: (token: string) => publicPost<InviteInspectResponse>('/invites/inspect', { token }),
  acceptInvite: (input: InviteAcceptInput) => publicPost<void>('/invites/accept', input),
  me: (signal?: AbortSignal) => get<MeResponse>('/auth/me', undefined, signal),
  setupTotp: () => post<TotpSetupResponse>('/auth/totp/setup'),
  confirmTotp: (input: TotpCodeInput) => post<SessionResponse>('/auth/totp/confirm', input),
  disableTotp: (input: TotpCodeInput) => post<void>('/auth/totp/disable', input),
};

export const ME_KEY = ['auth', 'me'] as const;
