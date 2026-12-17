/** Identidade fixa dos dados do E2E: só existe no banco de dev, nunca em produção. */
export const E2E = {
  agencyId: 'e2e00000-0000-4000-8000-000000000001',
  locationId: 'e2e00000-0000-4000-8000-000000000010',
  volumeLocationId: 'e2e00000-0000-4000-8000-000000000011',
  /** Sub-conta do E2E do loop inteligente (spec 06): séries e importações não tocam o calendário. */
  loopLocationId: 'e2e00000-0000-4000-8000-000000000012',
  /** Sub-conta do E2E da aprovação (spec 08): o modo muda no teste e volta a `NONE` no db-setup. */
  approvalLocationId: 'e2e00000-0000-4000-8000-000000000013',
  /** Sub-conta do E2E das filas evergreen (spec 11): filas e itens apagados no db-setup. */
  queuesLocationId: 'e2e00000-0000-4000-8000-000000000014',
  /** Sub-conta do E2E de categorias e tags (spec 12): categorias e tags apagadas no db-setup. */
  labelsLocationId: 'e2e00000-0000-4000-8000-000000000015',
  managerEmail: 'e2e-manager@e2e.local',
  perfEmail: 'e2e-perf@e2e.local',
  loopEmail: 'e2e-loop@e2e.local',
  queuesEmail: 'e2e-filas@e2e.local',
  labelsEmail: 'e2e-categorias@e2e.local',
  /** EDITOR e MANAGER da sub-conta da aprovação (spec 08). */
  editorEmail: 'e2e-editor@e2e.local',
  approverEmail: 'e2e-approver@e2e.local',
  /** OWNER da Agência E2E (spec 07: visão da agência e relatórios), com 2 etapas ligadas. */
  ownerEmail: 'e2e-owner@e2e.local',
  /** Segredo TOTP (base32) do OWNER, só do banco de dev: o teste calcula o código. */
  ownerTotpSecret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
  /** Senha só do banco de dev (política: 12+ caracteres, sem o e-mail nem nomes de papel). */
  password: 'Calendario-E2E-2026!',
  volumePosts: 500,
} as const;

export const API_PORT = 3210;
export const WEB_PORT = 4310;
export const WEB_URL = `http://localhost:${WEB_PORT}`;
