import type {
  AgencyOverviewResponse,
  AuditLogDto,
  LocationCreateInput,
  LocationDto,
  LocationUpdateInput,
  Paginated,
  UserDto,
  UserInviteInput,
  UserUpdateInput,
} from '@crmsociais/shared';
import { get, patch, post } from './api';
import type { Query } from './http';

const enc = encodeURIComponent;

export const agencyApi = {
  listLocations: (query: Query, signal?: AbortSignal) =>
    get<Paginated<LocationDto>>('/locations', query, signal),
  createLocation: (input: LocationCreateInput) => post<LocationDto>('/locations', input),
  updateLocation: (id: string, input: LocationUpdateInput) =>
    patch<LocationDto>(`/locations/${enc(id)}`, input),
  archiveLocation: (id: string) => post<LocationDto>(`/locations/${enc(id)}/archive`),
  unarchiveLocation: (id: string) => post<LocationDto>(`/locations/${enc(id)}/unarchive`),

  listUsers: (query: Query, signal?: AbortSignal) => get<Paginated<UserDto>>('/users', query, signal),
  inviteUser: (input: UserInviteInput) => post<UserDto>('/users/invite', input),
  resendInvite: (id: string) => post<void>(`/users/${enc(id)}/resend-invite`),
  updateUser: (id: string, input: UserUpdateInput) => patch<UserDto>(`/users/${enc(id)}`, input),
  deactivateUser: (id: string) => post<UserDto>(`/users/${enc(id)}/deactivate`),
  activateUser: (id: string) => post<UserDto>(`/users/${enc(id)}/activate`),
  resetTotp: (id: string) => post<void>(`/users/${enc(id)}/reset-totp`),

  /** Visão da agência (REL-01). */
  agencyOverview: (query: Query, signal?: AbortSignal) =>
    get<AgencyOverviewResponse>('/agency/overview', query, signal),

  listAuditLogs: (query: Query, signal?: AbortSignal) =>
    get<Paginated<AuditLogDto>>('/audit-logs', query, signal),
};
