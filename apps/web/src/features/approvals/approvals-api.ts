import type {
  ApprovalActionBody,
  ApprovalEvent,
  ApprovalLinkCreateBody,
  ApprovalLinkCreateResponse,
  ApprovalLinkList,
  ApprovalLinkSummary,
  ApprovalMode,
  LocationDetailDto,
  PostDetail,
  z,
} from '@crmsociais/shared';
import { get, post, put } from '@/lib/api';

const enc = encodeURIComponent;
const base = (locationId: string) => `/locations/${enc(locationId)}`;
const postBase = (locationId: string, postId: string) => `${base(locationId)}/posts/${enc(postId)}`;

/** Corpo da ação de aprovação antes dos padrões do schema. */
export type ApprovalActionRequest = z.input<typeof ApprovalActionBody>;
export type ApprovalLinkCreateRequest = z.input<typeof ApprovalLinkCreateBody>;

/** Chamadas da aprovação pela equipe (spec 08, seções 3.4 e 3.5). */
export const approvalsApi = {
  act: (locationId: string, postId: string, input: ApprovalActionRequest) =>
    post<PostDetail>(`${postBase(locationId, postId)}/approval`, input),
  events: (locationId: string, postId: string, signal?: AbortSignal) =>
    get<ApprovalEvent[]>(`${postBase(locationId, postId)}/approval-events`, undefined, signal),
  setMode: (locationId: string, mode: ApprovalMode) =>
    put<LocationDetailDto>(`${base(locationId)}/approval-mode`, { mode }),
  listLinks: (locationId: string, query: { page: number; pageSize: number }, signal?: AbortSignal) =>
    get<ApprovalLinkList>(`${base(locationId)}/approval-links`, query, signal),
  createLink: (locationId: string, input: ApprovalLinkCreateRequest) =>
    post<ApprovalLinkCreateResponse>(`${base(locationId)}/approval-links`, input),
  revokeLink: (locationId: string, linkId: string) =>
    post<ApprovalLinkSummary>(`${base(locationId)}/approval-links/${enc(linkId)}/revoke`),
};

export const approvalsKeys = {
  events: (locationId: string, postId: string) => ['approval-events', locationId, postId] as const,
  links: (locationId: string) => ['approval-links', locationId] as const,
};
