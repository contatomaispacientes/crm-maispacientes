import { EXPIRY_WARNING_DAYS } from '@crmsociais/shared';

const DAY_MS = 86_400_000;

/** Antecedência máxima do aviso de 7 dias (CON-06.2): a varredura busca até aqui. */
export const EXPIRY_NOTICE_HORIZON_MS = EXPIRY_WARNING_DAYS * DAY_MS;

/**
 * Marco de aviso de validade para um `reauth_at` (Regra 7, passo 4). Com ≤ 1 dia, só o de 1 dia;
 * já vencido (`mark-expired` cuida) ou longe demais, nenhum.
 */
export function expiryNoticeKind(reauthAt: Date, now: Date): 'EXPIRY_7D' | 'EXPIRY_1D' | null {
  const left = reauthAt.getTime() - now.getTime();
  if (left <= 0) return null;
  if (left <= DAY_MS) return 'EXPIRY_1D';
  if (left <= EXPIRY_NOTICE_HORIZON_MS) return 'EXPIRY_7D';
  return null;
}
