import type { ApprovalMode } from '../approval.js';
import { z } from '../zod.js';
import { DEFAULT_TIMEZONE, isValidIanaTimezone } from '../date.js';
import { type LocationRole, type LocationStatus, LocationStatusEnum, type UserStatus } from '../enums.js';
import { EMPTY_UPDATE_ERROR, hasSomeValue, paginationShape, safeText, SearchSchema } from './common.js';

export const TimezoneSchema = z.string().refine(isValidIanaTimezone, { error: 'Fuso horário inválido' });

const LocationName = safeText(2, 120);

export const LocationCreateSchema = z.strictObject({
  name: LocationName,
  timezone: TimezoneSchema.default(DEFAULT_TIMEZONE),
});
export type LocationCreateInput = z.infer<typeof LocationCreateSchema>;

/** Sem default: um PATCH só com o nome não pode trocar o fuso. */
export const LocationUpdateSchema = z
  .strictObject({
    name: LocationName.optional(),
    timezone: TimezoneSchema.optional(),
  })
  .refine(hasSomeValue, EMPTY_UPDATE_ERROR);
export type LocationUpdateInput = z.infer<typeof LocationUpdateSchema>;

export const LocationListQuerySchema = z.strictObject({
  ...paginationShape,
  search: SearchSchema,
  status: LocationStatusEnum.optional(),
});
export type LocationListQuery = z.infer<typeof LocationListQuerySchema>;

/** Sub-conta como as rotas de `/locations` devolvem. */
export interface LocationDto {
  id: string;
  name: string;
  timezone: string;
  status: LocationStatus;
  createdAt: string;
}

/** `GET /locations/:locationId`: com o papel efetivo de quem pediu. */
export interface LocationDetailDto extends LocationDto {
  myRole: LocationRole;
  /** Modo de aprovação da sub-conta (spec 08, APR-01.1). */
  approvalMode: ApprovalMode;
}

/** Um MEMBER vinculado à sub-conta (FND-05.5). */
export interface MemberDto {
  userId: string;
  name: string;
  email: string;
  status: UserStatus;
  role: LocationRole;
}
