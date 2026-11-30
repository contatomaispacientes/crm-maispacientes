import { z } from '../zod.js';
import { AgencyRoleEnum, LocationRoleEnum, UserStatusEnum } from '../enums.js';
import {
  EMPTY_UPDATE_ERROR,
  EmailSchema,
  hasSomeValue,
  paginationShape,
  PersonNameSchema,
  SearchSchema,
} from './common.js';

export const UserInviteSchema = z.strictObject({
  name: PersonNameSchema,
  email: EmailSchema,
  agencyRole: AgencyRoleEnum,
});
export type UserInviteInput = z.infer<typeof UserInviteSchema>;

export const UserUpdateSchema = z
  .strictObject({
    name: PersonNameSchema.optional(),
    agencyRole: AgencyRoleEnum.optional(),
  })
  .refine(hasSomeValue, EMPTY_UPDATE_ERROR);
export type UserUpdateInput = z.infer<typeof UserUpdateSchema>;

/** Ordenação só de lista fechada; o servidor traduz para um orderBy fixo (FND-08.2). */
export const UserSortEnum = z.enum(['name_asc', 'created_desc', 'last_login_desc']);
export type UserSort = z.infer<typeof UserSortEnum>;

export const UserListQuerySchema = z.strictObject({
  ...paginationShape,
  search: SearchSchema,
  agencyRole: AgencyRoleEnum.optional(),
  status: UserStatusEnum.optional(),
  sort: UserSortEnum.default('name_asc'),
});
export type UserListQuery = z.infer<typeof UserListQuerySchema>;

export const MemberUpsertSchema = z.strictObject({ role: LocationRoleEnum });
export type MemberUpsertInput = z.infer<typeof MemberUpsertSchema>;
