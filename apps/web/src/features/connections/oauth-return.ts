import {
  NO_ELIGIBLE_HINTS,
  OAUTH_ERROR_MESSAGES,
  OAUTH_RETURN_ERRORS,
  SOCIAL_AUTH_PROVIDERS,
  type OAuthReturnError,
  type SocialAuthProvider,
} from '@crmsociais/shared';
import { goToExternal } from '@/lib/external-navigation';

/** Chave do `sessionStorage` lida por `/conexao/retorno` (design, Front). */
export const OAUTH_RETURN_KEY = 'crm.oauth.return';

/** Para onde voltar: a sub-conta (equipe) ou a página pública do convite (cliente, CON-10.2). */
export type OAuthReturn = { kind: 'location'; locationId: string } | { kind: 'invite' };

/**
 * Guarda para onde voltar e sai para a tela de consentimento da rede (redirecionamento de página
 * inteira, design, Decisões). O `sessionStorage` é da aba: outra aba não herda o retorno.
 */
export function leaveForConsent(authorizeUrl: string, target: OAuthReturn): void {
  sessionStorage.setItem(OAUTH_RETURN_KEY, JSON.stringify(target));
  goToExternal(authorizeUrl);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** O retorno guardado por esta aba, ou `null` se não houver um válido. Não apaga. */
export function readOAuthReturn(): OAuthReturn | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(OAUTH_RETURN_KEY) ?? 'null') as {
      kind?: unknown;
      locationId?: unknown;
    } | null;
    if (value?.kind === 'invite') return { kind: 'invite' };
    if (value?.kind === 'location' && UUID.test(String(value.locationId))) {
      return { kind: 'location', locationId: String(value.locationId) };
    }
  } catch {
    // JSON inválido conta como "sem retorno".
  }
  return null;
}

/** Aviso que a tela de contas mostra depois do retorno (via `state` da navegação). */
export interface ConnectionNotice {
  tone: 'error' | 'success' | 'info';
  message: string;
  detail?: string;
}

export const GENERIC_RETURN_ERROR = 'Não foi possível concluir a conexão. Tente de novo.';
export const NO_RETURN_MESSAGE =
  'Não encontramos uma conexão em andamento nesta aba. Abra as contas da sub-conta e conecte de novo.';
export const GRANT_EXPIRED_NOTICE: ConnectionNotice = {
  tone: 'error',
  message: 'A autorização venceu. Conecte de novo.',
};
export const CANCELLED_NOTICE: ConnectionNotice = {
  tone: 'info',
  message: OAUTH_ERROR_MESSAGES.OAUTH_DENIED,
};

export type ReturnOutcome =
  | { kind: 'grant'; grantId: string }
  | { kind: 'reconnected' }
  | { kind: 'error'; notice: ConnectionNotice }
  | { kind: 'none' };

const isReturnError = (code: string): code is OAuthReturnError =>
  (OAUTH_RETURN_ERRORS as readonly string[]).includes(code);
const isProvider = (value: string | null): value is SocialAuthProvider =>
  value !== null && (SOCIAL_AUTH_PROVIDERS as readonly string[]).includes(value);

/**
 * Traduz a query que o callback manda (`?grant`, `?reconectada` ou `?erro`, design, Erros).
 * Os valores vêm da URL: só o que passa na checagem vira texto na tela.
 */
export function parseReturn(params: URLSearchParams): ReturnOutcome {
  const erro = params.get('erro');
  if (erro !== null) {
    if (!isReturnError(erro))
      return { kind: 'error', notice: { tone: 'error', message: GENERIC_RETURN_ERROR } };
    const notice: ConnectionNotice = {
      tone: erro === 'OAUTH_DENIED' ? 'info' : 'error',
      message: OAUTH_ERROR_MESSAGES[erro],
    };
    const rede = params.get('rede');
    if (erro === 'OAUTH_SCOPES_MISSING') {
      const missing = (params.get('faltam') ?? '')
        .split(',')
        .map((scope) => scope.trim())
        .filter((scope) => /^[\w.:/-]{1,200}$/.test(scope));
      if (missing.length > 0) notice.detail = `Permissões que faltaram: ${missing.join(', ')}.`;
    }
    if (erro === 'NO_ELIGIBLE_ACCOUNTS' && isProvider(rede)) notice.detail = `${NO_ELIGIBLE_HINTS[rede]}.`;
    return { kind: 'error', notice };
  }
  const grant = params.get('grant');
  if (grant !== null && UUID.test(grant)) return { kind: 'grant', grantId: grant };
  const reconnected = params.get('reconectada');
  if (reconnected !== null && UUID.test(reconnected)) return { kind: 'reconnected' };
  return { kind: 'none' };
}

/** Lê o aviso deixado no `state` da navegação, conferindo o formato. */
export function noticeFromState(state: unknown): ConnectionNotice | null {
  const notice = (state as { connectionNotice?: ConnectionNotice } | null)?.connectionNotice;
  if (!notice || typeof notice.message !== 'string') return null;
  if (!['error', 'success', 'info'].includes(notice.tone)) return null;
  return notice;
}
