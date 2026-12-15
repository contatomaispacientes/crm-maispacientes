import {
  ApprovalInspectBody,
  type ApprovalDecisionInput,
  type ApprovalInspectResponse,
  type ApprovalPostView,
} from '@crmsociais/shared';
import { parse, send } from '@/lib/http';

/**
 * Rotas públicas do link de aprovação (spec 08, 3.5): sem sessão e sempre `POST` com o token no
 * corpo, para ele não ir à URL, ao log de acesso nem ao `Referer` (APR-03.9).
 */
async function publicPost<T>(path: string, body: unknown): Promise<T> {
  return parse<T>(await send(path, { method: 'POST', body }, null));
}

export const publicApprovalApi = {
  inspect: (token: string) => publicPost<ApprovalInspectResponse>('/approval-links/inspect', { token }),
  decide: (body: ApprovalDecisionInput) => publicPost<ApprovalPostView>('/approval-links/decisions', body),
};

/** O token do link fica só no `sessionStorage` desta aba (como o convite da spec 01). */
export const APPROVAL_TOKEN_KEY = 'crm.approval.link';

// Mesmo formato do token do convite (ADR-017): `agência.sub-conta.segredo` em base64url.
const isToken = (value: unknown): value is string => ApprovalInspectBody.safeParse({ token: value }).success;

/**
 * Lê o token do fragmento (`/aprovar#<token>`; aceita também `#token=<token>`), guarda na aba e
 * devolve. Sem fragmento, usa o guardado (recarregar a página). Fragmento presente mas inválido
 * conta como link inválido e apaga o que havia.
 */
export function takeApprovalToken(hash: string): string | null {
  const raw = hash.replace(/^#/, '');
  if (raw !== '') {
    const fromHash = raw.startsWith('token=') ? new URLSearchParams(raw).get('token') : raw;
    if (!isToken(fromHash)) {
      sessionStorage.removeItem(APPROVAL_TOKEN_KEY);
      return null;
    }
    sessionStorage.setItem(APPROVAL_TOKEN_KEY, fromHash);
    return fromHash;
  }
  const stored = sessionStorage.getItem(APPROVAL_TOKEN_KEY);
  return isToken(stored) ? stored : null;
}

export const forgetApprovalToken = () => sessionStorage.removeItem(APPROVAL_TOKEN_KEY);
