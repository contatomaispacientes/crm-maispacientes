import type {
  ConnectInviteCreated,
  ConnectInviteCreateInput,
  ConnectInviteDto,
  ConnectInviteListQuery,
  DisconnectPreview,
  Paginated,
  GrantCandidates,
  IntegrationStatus,
  OAuthStartResult,
  ProviderAvailability,
  ReconnectInput,
  SocialAccountDto,
  SocialAuthProvider,
} from '@crmsociais/shared';
import { del, get, post } from '@/lib/api';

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
  candidates: (locationId: string, grantId: string, signal?: AbortSignal) =>
    get<GrantCandidates>(`${base(locationId)}/social-grants/${enc(grantId)}/candidates`, undefined, signal),
  confirm: (locationId: string, grantId: string, externalIds: string[]) =>
    post<SocialAccountDto[]>(`${base(locationId)}/social-grants/${enc(grantId)}/confirm`, { externalIds }),
  cancelGrant: (locationId: string, grantId: string) =>
    del(`${base(locationId)}/social-grants/${enc(grantId)}`),
  disconnectPreview: (locationId: string, accountId: string, signal?: AbortSignal) =>
    get<DisconnectPreview>(
      `${base(locationId)}/social-accounts/${enc(accountId)}/disconnect-preview`,
      undefined,
      signal,
    ),
  disconnect: (locationId: string, accountId: string) =>
    post<SocialAccountDto>(`${base(locationId)}/social-accounts/${enc(accountId)}/disconnect`),
  listInvites: (locationId: string, query: ConnectInviteListQuery, signal?: AbortSignal) =>
    get<Paginated<ConnectInviteDto>>(`${base(locationId)}/connect-invites`, query, signal),
  createInvite: (locationId: string, input: ConnectInviteCreateInput) =>
    post<ConnectInviteCreated>(`${base(locationId)}/connect-invites`, input),
  revokeInvite: (locationId: string, inviteId: string) =>
    post<ConnectInviteDto>(`${base(locationId)}/connect-invites/${enc(inviteId)}/revoke`),
};

/** Chaves das consultas; conectar, reconectar e desconectar invalidam as duas. */
export const connectionsKeys = {
  accounts: (locationId: string) => ['social-accounts', locationId] as const,
  status: (locationId: string) => ['integration-status', locationId] as const,
  providers: (locationId: string) => ['social-providers', locationId] as const,
  candidates: (locationId: string, grantId: string) => ['grant-candidates', locationId, grantId] as const,
  disconnectPreview: (locationId: string, accountId: string) =>
    ['disconnect-preview', locationId, accountId] as const,
  invites: (locationId: string) => ['connect-invites', locationId] as const,
};
