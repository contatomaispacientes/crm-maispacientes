import { goToExternal } from '@/lib/external-navigation';

/** Chave do `sessionStorage` lida por `/conexao/retorno` (design, Front). */
export const OAUTH_RETURN_KEY = 'crm.oauth.return';

export type OAuthReturn = { kind: 'location'; locationId: string };

/**
 * Guarda para onde voltar e sai para a tela de consentimento da rede (redirecionamento de página
 * inteira, design, Decisões). O `sessionStorage` é da aba: outra aba não herda o retorno.
 */
export function leaveForConsent(authorizeUrl: string, target: OAuthReturn): void {
  sessionStorage.setItem(OAUTH_RETURN_KEY, JSON.stringify(target));
  goToExternal(authorizeUrl);
}
