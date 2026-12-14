import {
  INVITE_VALIDITY,
  type SocialAccountStatus,
  type SocialAccountType,
  type SocialAuthProvider,
  type SocialPlatform,
  type SocialReauthReason,
  SocialAuthProviderEnum,
  SocialPlatformEnum,
} from '../social.js';
import { z } from '../zod.js';
import { PaginationSchema } from './common.js';

const hasNoRepeats = (values: readonly string[]) => new Set(values).size === values.length;
const NO_REPEATS_ERROR = { error: 'Há itens repetidos' };

const externalIds = z
  .array(z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/))
  .min(1)
  .max(50)
  .refine(hasNoRepeats, NO_REPEATS_ERROR);

export const OAuthStartSchema = z.strictObject({ provider: SocialAuthProviderEnum });
export type OAuthStartInput = z.infer<typeof OAuthStartSchema>;

/** Resposta do início do fluxo: o front faz `location.assign(authorizeUrl)`. */
export interface OAuthStartResult {
  authorizeUrl: string;
}

/** Se o ambiente tem as credenciais do app da rede; nenhuma credencial sai na resposta. */
export interface ProviderAvailability {
  provider: SocialAuthProvider;
  configured: boolean;
}

/** Só o Instagram escolhe o caminho na reconexão (CON-07.1). */
export const ReconnectSchema = z.strictObject({
  provider: z.enum(['META_FACEBOOK', 'META_INSTAGRAM']).optional(),
});
export type ReconnectInput = z.infer<typeof ReconnectSchema>;

/** Confirmação antes de desconectar (CON-08.1). */
export interface DisconnectPreview {
  scheduledPostsCount: number;
}

export const GrantConfirmSchema = z.strictObject({ externalIds });
export type GrantConfirmInput = z.infer<typeof GrantConfirmSchema>;

export const ConnectInviteCreateSchema = z.strictObject({
  platforms: z.array(SocialPlatformEnum).min(1).max(4).refine(hasNoRepeats, NO_REPEATS_ERROR),
  validityDays: z
    .number()
    .int()
    .min(INVITE_VALIDITY.min)
    .max(INVITE_VALIDITY.max)
    .default(INVITE_VALIDITY.default),
});
export type ConnectInviteCreateInput = z.infer<typeof ConnectInviteCreateSchema>;

/** `agência.sub-conta.segredo`, cada parte em base64url (design, Regra 9). */
export const ConnectInviteTokenSchema = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/),
});
export type ConnectInviteTokenInput = z.infer<typeof ConnectInviteTokenSchema>;

export const PublicOAuthStartSchema = ConnectInviteTokenSchema.extend({
  provider: SocialAuthProviderEnum,
}).strict();
export type PublicOAuthStartInput = z.infer<typeof PublicOAuthStartSchema>;

export const PublicGrantConfirmSchema = ConnectInviteTokenSchema.extend({ externalIds }).strict();
export type PublicGrantConfirmInput = z.infer<typeof PublicGrantConfirmSchema>;

export const ConnectInviteListQuerySchema = PaginationSchema;
export type ConnectInviteListQuery = z.infer<typeof ConnectInviteListQuerySchema>;

/** O que a agência poderá fazer com as contas conectadas pelo convite (CON-10.1). */
export const INVITE_CAPABILITIES = ['PUBLISH', 'READ_METRICS'] as const;
export type InviteCapability = (typeof INVITE_CAPABILITIES)[number];

/**
 * O que a página pública do convite mostra (CON-10.1, CON-10.3): nada além dos nomes, das redes
 * e dos provedores configurados que atendem alguma rede do convite.
 */
export interface PublicInvite {
  agencyName: string;
  locationName: string;
  platforms: SocialPlatform[];
  providers: SocialAuthProvider[];
  capabilities: InviteCapability[];
  expiresAt: string;
}

/** Confirmação pelo convite (CON-10.6): só rede, tipo e nome. */
export interface PublicConnectedAccount {
  platform: SocialPlatform;
  type: SocialAccountType;
  name: string;
}

/** Estado calculado na leitura (design, Regra 9.5). */
export type ConnectInviteStatus = 'ACTIVE' | 'EXPIRED' | 'REVOKED';

/** Convite como a lista o devolve (CON-09.3); nunca traz o token nem o hash. */
export interface ConnectInviteDto {
  id: string;
  platforms: SocialPlatform[];
  createdBy: { name: string };
  createdAt: string;
  expiresAt: string;
  status: ConnectInviteStatus;
  accountsConnected: number;
}

/** Resposta da criação: `url` só existe aqui (CON-09.2). */
export interface ConnectInviteCreated {
  invite: ConnectInviteDto;
  url: string;
}

const param = z.string().max(2048).optional();

/**
 * Parâmetros que as quatro redes mandam no retorno. É a única rota com parâmetros escolhidos
 * por terceiros: um parâmetro novo de uma rede entra aqui.
 */
export const OAuthCallbackQuerySchema = z.strictObject({
  code: param,
  state: param,
  scope: param,
  scopes: param,
  granted_scopes: param,
  denied_scopes: param,
  error: param,
  error_code: param,
  error_reason: param,
  error_description: param,
  error_message: param,
  authuser: param,
  prompt: param,
  hd: param,
});
export type OAuthCallbackQuery = z.infer<typeof OAuthCallbackQuerySchema>;

/** Disponibilidade de um candidato na seleção (CON-01.4); recalculada a cada pedido. */
export type CandidateAvailability = 'AVAILABLE' | 'CONNECTED_HERE' | 'CONNECTED_ELSEWHERE' | 'NOT_SUPPORTED';

export interface GrantCandidate {
  externalId: string;
  platform: SocialPlatform;
  type: SocialAccountType;
  name: string;
  username: string | null;
  /** Cópia da foto no storage (CON-04.4); `null` quando não há. */
  pictureUrl: string | null;
  availability: CandidateAvailability;
  /** Motivo e instrução quando `NOT_SUPPORTED` (CON-02.4). */
  reasonLabel?: string;
  /** Só para quem tem acesso à outra sub-conta (CON-03.2, CON-03.3). */
  elsewhereLocationName?: string;
}

export interface GrantCandidates {
  provider: SocialAuthProvider;
  /** Fim dos 30 min da seleção (CON-01.8). */
  expiresAt: string;
  candidates: GrantCandidate[];
}

/** Conta conectada como a api a devolve (design, seção API). */
export interface SocialAccountDto {
  id: string;
  platform: SocialPlatform;
  type: SocialAccountType;
  authProvider: SocialAuthProvider;
  name: string;
  username: string | null;
  avatarUrl: string | null;
  status: SocialAccountStatus;
  statusReason: SocialReauthReason | null;
  statusReasonLabel: string | null;
  connectedAt: string;
  connectedBy: { kind: 'user'; name: string } | { kind: 'invite' };
  validity: { kind: 'auto' } | { kind: 'days'; days: number; expiresAt: string } | null;
  needsAttention: boolean;
  /** O grant tem a permissão de comentar da rede (CMP-11.5); sempre falso no TikTok e no YouTube. */
  canComment: boolean;
}

/** Estado das integrações da sub-conta (CON-12.1). */
export interface IntegrationStatus {
  counts: Record<SocialAccountStatus, number>;
  actionRequired: Array<{
    accountId: string;
    platform: SocialPlatform;
    name: string;
    kind: 'NEEDS_REAUTH' | 'EXPIRING';
    reasonLabel: string;
    daysLeft?: number;
  }>;
}
