import { safeRedirect } from './redirect';
import { TOTP_SETUP_PATH } from '@/components/guards';
import type { TokenScope } from '@crmsociais/shared';

/** `?redirect=` repassado entre as telas de entrada, já filtrado (FND-11.4). */
export function redirectQuery(target: string): string {
  return target === '/' ? '' : `?redirect=${encodeURIComponent(target)}`;
}

/** Para onde vai quem acabou de entrar (ou já estava dentro) a partir de uma tela de login. */
export function afterLoginPath(redirect: string | null, scope: TokenScope | null): string {
  const target = safeRedirect(redirect);
  return scope === 'totp_setup' ? TOTP_SETUP_PATH + redirectQuery(target) : target;
}
