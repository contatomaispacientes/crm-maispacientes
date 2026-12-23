/**
 * Contrato comum dos adapters das redes (CON-NF2). O domínio fala só com isto; tokens em claro
 * só existem dentro do adapter e de quem cifra/decifra (CON-11.5).
 */
import type {
  SocialAccountType,
  SocialAuthProvider,
  SocialPlatform,
  SocialReauthReason,
} from '@crmsociais/shared';

/** Acesso obtido num login: vira um `social_grants`. */
export interface ProviderGrant {
  externalUserId: string;
  accessToken: string;
  refreshToken: string | null;
  accessExpiresAt: Date | null;
  refreshExpiresAt: Date | null;
  /** Quando a pessoa terá de entrar de novo; `null` = renovação automática (CON-04.2). */
  reauthAt: Date | null;
  /** Escopos realmente concedidos (CON-01.6). */
  scopes: string[];
}

/** Conta que o login enxerga e que pode (ou não) ser conectada (CON-01.2, CON-02.4). */
export interface AccountCandidate {
  platform: SocialPlatform;
  type: SocialAccountType;
  externalId: string;
  name: string;
  username: string | null;
  /** URL da foto na rede: só para copiar para o storage, nunca para o front (ADR-006). */
  pictureUrl: string | null;
  /** Token próprio do ativo (Página do Facebook); `null` usa o do grant. */
  accessToken: string | null;
  /** `null` = elegível; senão o motivo e a instrução mostrados na seleção. */
  ineligibleReason: string | null;
}

export interface AuthorizeInput {
  state: string;
  redirectUri: string;
  /** Só nos provedores com `usesPkce`. */
  codeChallenge?: string;
}

export interface ExchangeInput {
  code: string;
  redirectUri: string;
  codeVerifier?: string;
}

export interface CheckAccountInput {
  grant: ProviderGrant;
  platform: SocialPlatform;
  externalId: string;
  accountToken: string | null;
}

/** Resultado da verificação diária (CON-05.5). Acesso inválido é `ProviderAuthError`. */
export interface AccountSnapshot {
  name: string;
  username: string | null;
  pictureUrl: string | null;
  scopes: string[];
  reauthAt: Date | null;
}

export interface SocialProvider {
  readonly provider: SocialAuthProvider;
  readonly usesPkce: boolean;
  authorizeUrl(input: AuthorizeInput): string;
  /** Troca o código e, onde houver, o token curto pelo longo. Os escopos são os pedidos em `REQUIRED_SCOPES`. */
  exchangeCode(input: ExchangeInput): Promise<ProviderGrant>;
  listCandidates(grant: ProviderGrant): Promise<AccountCandidate[]>;
  checkAccount(input: CheckAccountInput): Promise<AccountSnapshot>;
  /** Ausente quando a rede não renova sem a pessoa (CON-05.1). Devolve todos os valores novos. */
  refresh?(grant: ProviderGrant): Promise<ProviderGrant>;
  /** Presente só quando o token é exclusivo da conta e pode ser revogado (CON-08.2, ADR-017). */
  revoke?(grant: ProviderGrant): Promise<void>;
}

/** A rede recusou o acesso: as contas do grant passam a `NEEDS_REAUTH` com este motivo (CON-05.3). */
export class ProviderAuthError extends Error {
  constructor(public readonly reason: SocialReauthReason) {
    super(`Acesso recusado pela rede: ${reason}`);
    this.name = 'ProviderAuthError';
  }
}

export type ProviderTemporaryKind = 'TIMEOUT' | 'NETWORK' | 'SERVER_ERROR' | 'RATE_LIMITED' | 'BAD_RESPONSE';

/** Falha passageira: tenta de novo mais tarde, sem mudar o status da conta (CON-05.2). */
export class ProviderTemporaryError extends Error {
  /**
   * `providerCode`: só o código e o subcódigo da rede (ex.: `100/2207066`), para o log do
   * diagnóstico; nunca a mensagem, o token nem o payload.
   */
  constructor(
    public readonly kind: ProviderTemporaryKind,
    public readonly providerCode?: string,
  ) {
    super(`Falha temporária da rede: ${kind}`);
    this.name = 'ProviderTemporaryError';
  }
}

/** Sem credenciais do app no ambiente (a api responde `PROVIDER_NOT_CONFIGURED`). */
export class ProviderNotConfiguredError extends Error {
  constructor(public readonly provider: SocialAuthProvider) {
    super(`Provedor não configurado: ${provider}`);
    this.name = 'ProviderNotConfiguredError';
  }
}
