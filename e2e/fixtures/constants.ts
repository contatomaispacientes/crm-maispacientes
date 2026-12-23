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
  /** Sub-conta do E2E de metas e alertas (spec 13): metas e ajustes de alerta apagados no db-setup. */
  goalsLocationId: 'e2e00000-0000-4000-8000-000000000016',
  /** Sub-conta do E2E do conector MCP (spec 14): o Claude cria um rascunho nela. */
  mcpLocationId: 'e2e00000-0000-4000-8000-000000000017',
  /** Sub-conta do E2E do histórico das redes (spec 15): só o Instagram falso, com grant. */
  historyLocationId: 'e2e00000-0000-4000-8000-000000000018',
  /** Sub-conta do E2E da colaboração (spec 16): só o Instagram falso, com grant, e uma foto pronta. */
  collabLocationId: 'e2e00000-0000-4000-8000-000000000019',
  /** Foto `READY` da sub-conta da colaboração, escolhida na biblioteca do composer. */
  collabAssetId: 'e2e00000-0000-4000-8000-0000000001c1',
  managerEmail: 'e2e-manager@e2e.local',
  perfEmail: 'e2e-perf@e2e.local',
  loopEmail: 'e2e-loop@e2e.local',
  queuesEmail: 'e2e-filas@e2e.local',
  labelsEmail: 'e2e-categorias@e2e.local',
  /** MANAGER e VIEWER da sub-conta de metas (spec 13). */
  goalsEmail: 'e2e-metas@e2e.local',
  goalsViewerEmail: 'e2e-metas-leitura@e2e.local',
  /** MEMBER (MANAGER) da sub-conta do conector (spec 14): vê o aviso na tela de consentimento. */
  mcpMemberEmail: 'e2e-claude@e2e.local',
  /** MANAGER da sub-conta do histórico (spec 15): importa e vê o andamento. */
  historyEmail: 'e2e-historico@e2e.local',
  /** MANAGER da sub-conta da colaboração (spec 16): cria, publica e vê os convites. */
  collabEmail: 'e2e-colab@e2e.local',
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
