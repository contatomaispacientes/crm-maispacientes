import { ApiError } from './http';

const MESSAGES: Record<string, string> = {
  INVALID_CREDENTIALS: 'E-mail ou senha inválidos.',
  TOTP_INVALID: 'Código inválido ou já usado.',
};

/** Texto de um erro das telas de autenticação. Sem entrada própria, vale a mensagem da API. */
export function authErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return 'Não foi possível falar com o servidor. Verifique a conexão e tente de novo.';
  }
  if (error.code === 'ACCOUNT_LOCKED') {
    const minutes = (error.details as { retryAfterMinutes?: number } | undefined)?.retryAfterMinutes;
    if (minutes) {
      return `Muitas tentativas erradas. Tente de novo em ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}.`;
    }
  }
  return MESSAGES[error.code] ?? error.message;
}

export const hasCode = (error: unknown, code: string) => error instanceof ApiError && error.code === code;
