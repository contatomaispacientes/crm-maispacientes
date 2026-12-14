import {
  EXPIRY_WARNING_DAYS,
  REAUTH_REASON_LABELS,
  type SocialAccountDto,
  daysLeft,
  hasCommentScopes,
} from '@crmsociais/shared';
import type { Prisma } from '../../generated/prisma/client';

/** O que o mapeamento lê: a conta, o grant (validade) e quem conectou. Nenhum token entra. */
export const ACCOUNT_DTO_SELECT = {
  id: true,
  platform: true,
  type: true,
  authProvider: true,
  name: true,
  username: true,
  avatarKey: true,
  status: true,
  statusReason: true,
  connectedAt: true,
  connectedViaInviteId: true,
  connectedBy: { select: { name: true } },
  grant: { select: { reauthAt: true, scopes: true } },
} satisfies Prisma.SocialAccountSelect;

type AccountRow = Prisma.SocialAccountGetPayload<{ select: typeof ACCOUNT_DTO_SELECT }>;

export function toAccountDto(row: AccountRow, mediaPublicUrl: string, now = new Date()): SocialAccountDto {
  const validity: SocialAccountDto['validity'] =
    row.status === 'DISCONNECTED' || !row.grant
      ? null
      : row.grant.reauthAt === null
        ? { kind: 'auto' }
        : {
            kind: 'days',
            days: daysLeft(row.grant.reauthAt, now),
            expiresAt: row.grant.reauthAt.toISOString(),
          };
  return {
    id: row.id,
    platform: row.platform,
    type: row.type,
    authProvider: row.authProvider,
    name: row.name,
    username: row.username,
    avatarUrl: row.avatarKey ? `${mediaPublicUrl.replace(/\/+$/, '')}/${row.avatarKey}` : null,
    status: row.status,
    statusReason: row.statusReason,
    statusReasonLabel: row.statusReason ? REAUTH_REASON_LABELS[row.statusReason] : null,
    connectedAt: row.connectedAt.toISOString(),
    connectedBy:
      row.connectedBy && !row.connectedViaInviteId
        ? { kind: 'user', name: row.connectedBy.name }
        : { kind: 'invite' },
    validity,
    needsAttention:
      row.status === 'NEEDS_REAUTH' ||
      (row.status === 'ACTIVE' && validity?.kind === 'days' && validity.days <= EXPIRY_WARNING_DAYS),
    // Escopos do grant, atualizados pela verificação diária (CMP-11.5).
    canComment: !!row.grant && hasCommentScopes(row.authProvider, row.platform, row.grant.scopes),
  };
}
