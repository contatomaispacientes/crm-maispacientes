import type { SocialAccountDto, SocialAccountType, SocialAuthProvider } from '@crmsociais/shared';

export const ACCOUNT_TYPE_LABEL: Record<SocialAccountType, string> = {
  FACEBOOK_PAGE: 'Página',
  INSTAGRAM_BUSINESS: 'Conta comercial',
  INSTAGRAM_CREATOR: 'Conta de criador',
  TIKTOK_PROFILE: 'Perfil',
  YOUTUBE_CHANNEL: 'Canal',
};

/** Itens do menu "Conectar rede", na ordem do design (CON-02.2). */
export const CONNECT_OPTIONS: ReadonlyArray<{ provider: SocialAuthProvider; label: string; hint?: string }> =
  [
    { provider: 'META_FACEBOOK', label: 'Facebook e Instagram', hint: 'Pelo login do Facebook' },
    { provider: 'META_INSTAGRAM', label: 'Instagram sem Página', hint: 'Conta profissional sem Página' },
    { provider: 'TIKTOK', label: 'TikTok' },
    { provider: 'GOOGLE', label: 'YouTube' },
  ];

/** "renovação automática" ou "vence em N dias" (CON-04.1, CON-04.2). */
export function validityLabel(validity: SocialAccountDto['validity']): string | null {
  if (!validity) return null;
  if (validity.kind === 'auto') return 'Renovação automática';
  if (validity.days === 0) return 'Vence hoje';
  if (validity.days === 1) return 'Vence amanhã';
  return `Vence em ${validity.days} dias`;
}

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
