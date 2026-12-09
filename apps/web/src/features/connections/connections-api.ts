import type {
  IntegrationStatus,
  OAuthStartResult,
  ProviderAvailability,
  ReconnectInput,
  SocialAccountDto,
  SocialAuthProvider,
} from '@crmsociais/shared';
import { get, post } from '@/lib/api';

const enc = encodeURIComponent;
const base = (locationId: string) => `/locations/${enc(locationId)}`;

/** Chamadas das contas conectadas da sub-conta (spec 01, seção API). */
export const connectionsApi = {
  listAccounts: (locationId: string, signal?: AbortSignal) =>
    get<SocialAccountDto[]>(`${base(locationId)}/social-accounts`, undefined, signal),
  integrationStatus: (locationId: string, signal?: AbortSignal) =>
    get<IntegrationStatus>(`${base(locationId)}/integration-status`, undefined, signal),
  providers: (locationId: string, signal?: AbortSignal) =>
    get<ProviderAvailability[]>(`${base(locationId)}/social-providers`, undefined, signal),
  start: (locationId: string, provider: SocialAuthProvider) =>
    post<OAuthStartResult>(`${base(locationId)}/social-oauth/start`, { provider }),
  reconnect: (locationId: string, accountId: string, input: ReconnectInput) =>
    post<OAuthStartResult>(`${base(locationId)}/social-accounts/${enc(accountId)}/reconnect`, input),
};

/** Chaves das consultas; conectar, reconectar e desconectar invalidam as duas. */
export const connectionsKeys = {
  accounts: (locationId: string) => ['social-accounts', locationId] as const,
  status: (locationId: string) => ['integration-status', locationId] as const,
  providers: (locationId: string) => ['social-providers', locationId] as const,
};
