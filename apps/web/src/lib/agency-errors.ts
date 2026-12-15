import { ApiError } from './http';

const MESSAGES: Record<string, string> = {
  LOCATION_NAME_TAKEN: 'Já existe uma sub-conta ativa com esse nome.',
  LOCATION_ARCHIVED: 'Esta sub-conta está arquivada. Reative para alterar.',
  EMAIL_IN_USE: 'Já existe um usuário com esse e-mail.',
  LAST_OWNER: 'A agência precisa ter pelo menos um dono ativo.',
  INVITE_NOT_PENDING: 'Este usuário já aceitou o convite.',
  FORBIDDEN: 'Você não tem permissão para fazer isso.',
  NOT_FOUND: 'Não encontramos este item. Atualize a lista.',
  RATE_LIMITED: 'Muitas tentativas seguidas. Aguarde um instante.',
  NOTIFICATION_NOT_FOUND: 'Esta notificação não existe mais. Atualize a lista.',
};

/** Texto de um erro de ação da agência. Sem entrada própria, vale a mensagem da API. */
export function agencyErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return 'Não foi possível falar com o servidor. Verifique a conexão e tente de novo.';
  }
  return MESSAGES[error.code] ?? error.message;
}
