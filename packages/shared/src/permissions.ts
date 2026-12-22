import type { AgencyRole, LocationRole } from './enums.js';

/**
 * Matriz única de permissões (design da spec 00, seção Permissões), usada pelo
 * PermissionsGuard da API e pelo menu/botões do web. Permissões de agência dependem
 * só do papel na agência; permissões de sub-conta dependem do papel efetivo na sub-conta.
 */
export const PERMISSIONS = Object.freeze({
  LOCATIONS_MANAGE: { scope: 'agency', roles: ['OWNER', 'ADMIN'] },
  USERS_MANAGE: { scope: 'agency', roles: ['OWNER', 'ADMIN'] },
  USERS_MANAGE_OWNERS: { scope: 'agency', roles: ['OWNER'] },
  USERS_RESET_TOTP: { scope: 'agency', roles: ['OWNER'] },
  AUDIT_VIEW: { scope: 'agency', roles: ['OWNER', 'ADMIN'] },
  LOCATION_VIEW: { scope: 'location', roles: ['MANAGER', 'EDITOR', 'VIEWER'] },
  MEDIA_VIEW: { scope: 'location', roles: ['MANAGER', 'EDITOR', 'VIEWER'] },
  MEDIA_UPLOAD: { scope: 'location', roles: ['MANAGER', 'EDITOR'] },
  MEDIA_DELETE: { scope: 'location', roles: ['MANAGER', 'EDITOR'] },
  SOCIAL_ACCOUNTS_VIEW: { scope: 'location', roles: ['MANAGER', 'EDITOR', 'VIEWER'] },
  SOCIAL_ACCOUNTS_MANAGE: { scope: 'location', roles: ['MANAGER'] },
  // Spec 02 (AGE-01.4, AGE-03.5).
  POSTS_VIEW: { scope: 'location', roles: ['MANAGER', 'EDITOR', 'VIEWER'] },
  POSTS_EDIT: { scope: 'location', roles: ['MANAGER', 'EDITOR'] },
  POSTS_PUBLISH: { scope: 'location', roles: ['MANAGER'] },
  // Spec 04 (MET-08.1): mesmos papéis de POSTS_VIEW, separada para a spec 07.
  METRICS_VIEW: { scope: 'location', roles: ['MANAGER', 'EDITOR', 'VIEWER'] },
  // Spec 07 (REL-05.1): configurar o envio mensal e "Enviar agora". OWNER e ADMIN atuam como MANAGER.
  REPORTS_MANAGE: { scope: 'location', roles: ['MANAGER'] },
  // Spec 15 (HIS-01.7): importar e cancelar o histórico das redes. OWNER e ADMIN atuam como MANAGER.
  HISTORY_IMPORT: { scope: 'location', roles: ['MANAGER'] },
} as const satisfies Record<
  string,
  { scope: 'agency'; roles: readonly AgencyRole[] } | { scope: 'location'; roles: readonly LocationRole[] }
>);

export type Permission = keyof typeof PERMISSIONS;

export interface PermissionSubject {
  agencyRole: AgencyRole;
  /** Papel do vínculo em location_users (só para MEMBER). */
  locationRole?: LocationRole | null;
}

/** OWNER e ADMIN atuam como MANAGER em qualquer sub-conta; MEMBER usa o vínculo, se houver. */
export function effectiveLocationRole(
  agencyRole: AgencyRole,
  membershipRole: LocationRole | null | undefined,
): LocationRole | null {
  if (agencyRole === 'OWNER' || agencyRole === 'ADMIN') return 'MANAGER';
  return membershipRole ?? null;
}

export function can(subject: PermissionSubject, permission: Permission): boolean {
  const rule = PERMISSIONS[permission];
  if (rule.scope === 'agency') {
    return (rule.roles as readonly AgencyRole[]).includes(subject.agencyRole);
  }
  const role = effectiveLocationRole(subject.agencyRole, subject.locationRole);
  return role !== null && (rule.roles as readonly LocationRole[]).includes(role);
}
