import type { LucideIcon } from 'lucide-react';
import {
  Building2,
  CalendarDays,
  ClipboardCheck,
  ChartColumn,
  Images,
  LayoutDashboard,
  Link2,
  ListOrdered,
  Plug,
  ScrollText,
  Settings2,
  Tags,
  Users,
} from 'lucide-react';
import type { Permission } from '@crmsociais/shared';

export interface LocationSection {
  segment: string;
  label: string;
  icon: LucideIcon;
  permission: Permission;
}

/** Seções dentro de uma sub-conta: `/l/:locationId/<segment>`. */
export const LOCATION_SECTIONS: readonly LocationSection[] = [
  { segment: 'calendario', label: 'Calendário', icon: CalendarDays, permission: 'POSTS_VIEW' },
  { segment: 'aprovacoes', label: 'Aprovações', icon: ClipboardCheck, permission: 'POSTS_VIEW' },
  { segment: 'filas', label: 'Filas', icon: ListOrdered, permission: 'POSTS_VIEW' },
  { segment: 'categorias', label: 'Categorias e tags', icon: Tags, permission: 'POSTS_VIEW' },
  { segment: 'estatisticas', label: 'Estatísticas', icon: ChartColumn, permission: 'METRICS_VIEW' },
  { segment: 'midia', label: 'Mídia', icon: Images, permission: 'MEDIA_VIEW' },
  { segment: 'contas', label: 'Contas', icon: Link2, permission: 'SOCIAL_ACCOUNTS_VIEW' },
  { segment: 'configuracoes', label: 'Configurações', icon: Settings2, permission: 'LOCATION_VIEW' },
];

export const DEFAULT_LOCATION_SECTION = 'midia';

export interface AgencyItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Sem permissão: todo usuário logado vê (a API filtra o conteúdo). */
  permission?: Permission;
}

export const AGENCY_OVERVIEW_PATH = '/agencia/visao-geral';

export const AGENCY_ITEMS: readonly AgencyItem[] = [
  // Spec 07 (REL-01.1, REL-05.1): cada um vê as sub-contas que acessa.
  { to: AGENCY_OVERVIEW_PATH, label: 'Visão geral', icon: LayoutDashboard },
  { to: '/agencia/sub-contas', label: 'Sub-contas', icon: Building2, permission: 'LOCATIONS_MANAGE' },
  { to: '/agencia/usuarios', label: 'Usuários', icon: Users, permission: 'USERS_MANAGE' },
  { to: '/agencia/integracoes', label: 'Integrações', icon: Plug, permission: 'USERS_MANAGE' },
  { to: '/agencia/auditoria', label: 'Auditoria', icon: ScrollText, permission: 'AUDIT_VIEW' },
];

export function locationPath(locationId: string, segment = DEFAULT_LOCATION_SECTION): string {
  return `/l/${encodeURIComponent(locationId)}/${segment}`;
}

/**
 * Destino ao trocar de sub-conta (FND-11.3): mantém a seção (`/l/A/midia` → `/l/B/midia`). O que
 * vem depois da seção (um asset, filtros da busca) é da sub-conta anterior e fica para trás.
 */
export function switchLocationPath(currentPathname: string, nextLocationId: string): string {
  const segment = /^\/l\/[^/]+\/([^/?#]+)/.exec(currentPathname)?.[1];
  const known = LOCATION_SECTIONS.some((section) => section.segment === segment);
  return locationPath(nextLocationId, known ? segment : DEFAULT_LOCATION_SECTION);
}
