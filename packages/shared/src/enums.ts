import { z } from './zod.js';

/** Papel do usuário na agência (data-model.md: users.agency_role). */
export const AGENCY_ROLES = ['OWNER', 'ADMIN', 'MEMBER'] as const;
export type AgencyRole = (typeof AGENCY_ROLES)[number];
export const AgencyRoleEnum = z.enum(AGENCY_ROLES);

/** Papel de um MEMBER dentro de uma sub-conta (location_users.role). */
export const LOCATION_ROLES = ['MANAGER', 'EDITOR', 'VIEWER'] as const;
export type LocationRole = (typeof LOCATION_ROLES)[number];
export const LocationRoleEnum = z.enum(LOCATION_ROLES);

export const LOCATION_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export type LocationStatus = (typeof LOCATION_STATUSES)[number];
export const LocationStatusEnum = z.enum(LOCATION_STATUSES);

/** Situação derivada do usuário: PENDING = convite ainda não aceito (sem senha). */
export const USER_STATUSES = ['ACTIVE', 'INACTIVE', 'PENDING'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];
export const UserStatusEnum = z.enum(USER_STATUSES);

export const ASSET_KINDS = ['IMAGE', 'VIDEO', 'DOCUMENT'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];
export const AssetKindEnum = z.enum(ASSET_KINDS);

export const ASSET_STATUSES = ['PENDING', 'READY'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

/** Escopo do access token: `totp_setup` só permite configurar as 2 etapas (FND-03.3). */
export const TOKEN_SCOPES = ['full', 'totp_setup'] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];
