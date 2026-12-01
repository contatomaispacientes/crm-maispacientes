import type { AgencyRole, LocationRole } from '@crmsociais/shared';

export const AGENCY_ROLE_LABEL: Record<AgencyRole, string> = {
  OWNER: 'Dono',
  ADMIN: 'Administrador',
  MEMBER: 'Membro',
};

export const LOCATION_ROLE_LABEL: Record<LocationRole, string> = {
  MANAGER: 'Gestor',
  EDITOR: 'Editor',
  VIEWER: 'Leitura',
};
