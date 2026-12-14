import type {
  AssetDto,
  AssetUploadDto,
  AssetUploadInput,
  LocationDetailDto,
  LocationUpdateInput,
  MemberDto,
  MemberUpsertInput,
  Paginated,
  UserDto,
} from '@crmsociais/shared';
import { del, get, patch, post, put } from './api';
import type { Query } from './http';

const enc = encodeURIComponent;
const base = (locationId: string) => `/locations/${enc(locationId)}`;

/** Chamadas de dados da sub-conta aberta (mídia e membros). */
export const locationApi = {
  listAssets: (locationId: string, query: Query, signal?: AbortSignal) =>
    get<Paginated<AssetDto>>(`${base(locationId)}/assets`, query, signal),
  requestUpload: (locationId: string, input: AssetUploadInput) =>
    post<AssetUploadDto>(`${base(locationId)}/assets/uploads`, input),
  getAsset: (locationId: string, assetId: string, signal?: AbortSignal) =>
    get<AssetDto>(`${base(locationId)}/assets/${enc(assetId)}`, undefined, signal),
  completeUpload: (locationId: string, assetId: string) =>
    post<AssetDto>(`${base(locationId)}/assets/${enc(assetId)}/complete`),
  deleteAsset: (locationId: string, assetId: string) => del(`${base(locationId)}/assets/${enc(assetId)}`),

  updateLocation: (locationId: string, input: LocationUpdateInput) =>
    patch<LocationDetailDto>(base(locationId), input),
  listMembers: (locationId: string, signal?: AbortSignal) =>
    get<MemberDto[]>(`${base(locationId)}/members`, undefined, signal),
  setMember: (locationId: string, userId: string, input: MemberUpsertInput) =>
    put<MemberDto>(`${base(locationId)}/members/${enc(userId)}`, input),
  removeMember: (locationId: string, userId: string) => del(`${base(locationId)}/members/${enc(userId)}`),
  /** Candidatos a membro: usuários MEMBER ativos da agência (só quem gerencia usuários). */
  listMemberCandidates: (search: string, signal?: AbortSignal) =>
    get<Paginated<UserDto>>(
      '/users',
      { agencyRole: 'MEMBER', status: 'ACTIVE', search, pageSize: 20 },
      signal,
    ),
};
