/** Contratos das conexões com redes sociais (design da spec 01). */
import { z } from './zod.js';

export const SOCIAL_PLATFORMS = ['FACEBOOK', 'INSTAGRAM', 'TIKTOK', 'YOUTUBE'] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];
export const SocialPlatformEnum = z.enum(SOCIAL_PLATFORMS);

/** Caminho de autorização: o Instagram tem dois (CON-02.2). */
export const SOCIAL_AUTH_PROVIDERS = ['META_FACEBOOK', 'META_INSTAGRAM', 'TIKTOK', 'GOOGLE'] as const;
export type SocialAuthProvider = (typeof SOCIAL_AUTH_PROVIDERS)[number];
export const SocialAuthProviderEnum = z.enum(SOCIAL_AUTH_PROVIDERS);

export const SOCIAL_ACCOUNT_TYPES = [
  'FACEBOOK_PAGE',
  'INSTAGRAM_BUSINESS',
  'INSTAGRAM_CREATOR',
  'TIKTOK_PROFILE',
  'YOUTUBE_CHANNEL',
] as const;
export type SocialAccountType = (typeof SOCIAL_ACCOUNT_TYPES)[number];
export const SocialAccountTypeEnum = z.enum(SOCIAL_ACCOUNT_TYPES);

export const SOCIAL_ACCOUNT_STATUSES = ['ACTIVE', 'NEEDS_REAUTH', 'DISCONNECTED'] as const;
export type SocialAccountStatus = (typeof SOCIAL_ACCOUNT_STATUSES)[number];
export const SocialAccountStatusEnum = z.enum(SOCIAL_ACCOUNT_STATUSES);

export const SOCIAL_GRANT_STATUSES = ['PENDING', 'ACTIVE'] as const;
export type SocialGrantStatus = (typeof SOCIAL_GRANT_STATUSES)[number];

export const SOCIAL_REAUTH_REASONS = [
  'TOKEN_REVOKED',
  'TOKEN_EXPIRED',
  'PASSWORD_CHANGED',
  'PERMISSION_REMOVED',
  'ACCOUNT_UNAVAILABLE',
  'AUTH_ERROR',
] as const;
export type SocialReauthReason = (typeof SOCIAL_REAUTH_REASONS)[number];

export const SOCIAL_NOTICE_KINDS = ['EXPIRY_7D', 'EXPIRY_1D', 'NEEDS_REAUTH'] as const;
export type SocialNoticeKind = (typeof SOCIAL_NOTICE_KINDS)[number];

/** Nome da rede na interface e nos e-mails. */
export const PLATFORM_LABELS: Record<SocialPlatform, string> = {
  FACEBOOK: 'Facebook',
  INSTAGRAM: 'Instagram',
  TIKTOK: 'TikTok',
  YOUTUBE: 'YouTube',
};

export const PROVIDER_PLATFORMS = {
  META_FACEBOOK: ['FACEBOOK', 'INSTAGRAM'],
  META_INSTAGRAM: ['INSTAGRAM'],
  TIKTOK: ['TIKTOK'],
  GOOGLE: ['YOUTUBE'],
} as const satisfies Record<SocialAuthProvider, readonly SocialPlatform[]>;

/** Segmento da rota do callback: `/api/v1/oauth/{slug}/callback`. */
export const PROVIDER_SLUG = {
  META_FACEBOOK: 'meta-facebook',
  META_INSTAGRAM: 'meta-instagram',
  TIKTOK: 'tiktok',
  GOOGLE: 'google',
} as const satisfies Record<SocialAuthProvider, string>;

const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/';

/** Escopos de publicação e de métricas pedidos a cada provedor (CON-01.1), como a rede os devolve. */
export const REQUIRED_SCOPES: Record<SocialAuthProvider, readonly string[]> = {
  META_FACEBOOK: [
    'pages_show_list',
    'pages_manage_posts',
    'pages_read_engagement',
    'read_insights',
    'business_management',
    'instagram_basic',
    'instagram_content_publish',
    'instagram_manage_insights',
  ],
  // Unified Login (ADR-019): os mesmos nomes do caminho pelo Facebook.
  META_INSTAGRAM: ['instagram_basic', 'instagram_content_publish', 'instagram_manage_insights'],
  TIKTOK: ['user.info.basic', 'user.info.stats', 'video.publish', 'video.list'],
  GOOGLE: [
    `${GOOGLE_SCOPE}youtube.upload`,
    `${GOOGLE_SCOPE}youtube.readonly`,
    `${GOOGLE_SCOPE}yt-analytics.readonly`,
  ],
};

/**
 * Escopos para publicar o primeiro comentário (CMP-11.5), por provedor e rede. Ficam fora de
 * `REQUIRED_SCOPES`: conectar sem eles é possível, e a verificação diária não derruba a conta.
 */
export const COMMENT_SCOPES: Readonly<
  Partial<Record<SocialAuthProvider, Readonly<Partial<Record<SocialPlatform, readonly string[]>>>>>
> = {
  META_FACEBOOK: { FACEBOOK: ['pages_manage_engagement'], INSTAGRAM: ['instagram_manage_comments'] },
  // Unified Login (ADR-019): os mesmos nomes do caminho pelo Facebook.
  META_INSTAGRAM: { INSTAGRAM: ['instagram_manage_comments'] },
};

/** A conta (rede + provedor + escopos concedidos) pode publicar o primeiro comentário. */
export function hasCommentScopes(
  provider: SocialAuthProvider,
  platform: SocialPlatform,
  granted: readonly string[],
): boolean {
  const needed = COMMENT_SCOPES[provider]?.[platform];
  return needed !== undefined && needed.every((scope) => granted.includes(scope));
}

export const REAUTH_REASON_LABELS: Record<SocialReauthReason, string> = {
  TOKEN_REVOKED: 'O acesso foi removido na rede',
  TOKEN_EXPIRED: 'O acesso venceu',
  PASSWORD_CHANGED: 'A senha da conta foi trocada',
  PERMISSION_REMOVED: 'Uma permissão foi removida',
  ACCOUNT_UNAVAILABLE: 'A conta não aparece mais para este login',
  AUTH_ERROR: 'A rede recusou o acesso',
};

/** Motivo provável quando o acesso não traz nenhuma conta elegível (CON-01.7). */
export const NO_ELIGIBLE_HINTS: Record<SocialAuthProvider, string> = {
  META_FACEBOOK: 'Confira se você administra a Página e se o Instagram é profissional e vinculado a ela',
  META_INSTAGRAM: 'Mude a conta para profissional nas configurações do Instagram',
  TIKTOK: 'Não encontramos um perfil do TikTok nesta autorização. Tente conectar de novo',
  GOOGLE: 'Esta conta Google não tem canal no YouTube',
};

/** Códigos que o callback manda ao front em `?erro=`. */
export const OAUTH_RETURN_ERRORS = [
  'OAUTH_STATE_INVALID',
  'OAUTH_DENIED',
  'OAUTH_SCOPES_MISSING',
  'NO_ELIGIBLE_ACCOUNTS',
  'RECONNECT_ACCOUNT_MISMATCH',
  'PLATFORM_UNAVAILABLE',
  'ACCOUNT_ALREADY_CONNECTED',
] as const;
export type OAuthReturnError = (typeof OAUTH_RETURN_ERRORS)[number];

export const OAUTH_ERROR_MESSAGES: Record<OAuthReturnError, string> = {
  OAUTH_STATE_INVALID: 'O pedido de conexão venceu ou já foi usado. Conecte de novo.',
  OAUTH_DENIED: 'A conexão foi cancelada. Nada foi alterado.',
  OAUTH_SCOPES_MISSING: 'Faltaram permissões. Conecte de novo e aceite todas as pedidas.',
  NO_ELIGIBLE_ACCOUNTS: 'Nenhuma conta que possa ser conectada foi encontrada.',
  RECONNECT_ACCOUNT_MISMATCH: 'Este login não tem acesso à conta que você queria reconectar.',
  PLATFORM_UNAVAILABLE: 'A rede não respondeu. Tente de novo em alguns minutos.',
  ACCOUNT_ALREADY_CONNECTED: 'Esta conta já está conectada em outra sub-conta.',
};

/** Validade a partir da qual a conta ganha destaque e aviso (CON-04.3, CON-06.1, CON-06.2). */
export const EXPIRY_WARNING_DAYS = 7;

/** Dias até a pessoa ter de entrar de novo, arredondados para cima (CON-04.2). */
export const daysLeft = (reauthAt: Date, now: Date) =>
  Math.max(0, Math.ceil((reauthAt.getTime() - now.getTime()) / 86_400_000));

/** Validade do convite ao cliente, em dias (CON-09.6). */
export const INVITE_VALIDITY = { min: 1, max: 30, default: 7 } as const;
