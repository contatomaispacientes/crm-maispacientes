/**
 * FND-06.7: uma linha por rota de sub-conta. Toda rota nova com `:locationId` entra aqui, senão o
 * meta-teste de `isolation.int-spec.ts` falha.
 */
export interface IsolationCase {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Como o Nest registra, sem o prefixo /api/v1. */
  path: string;
  /** Corpo válido: a recusa precisa vir do isolamento, não da validação. */
  body?: object;
}

/** Linha válida de importação CSV (LOP-05.2). */
const IMPORT_ROW = {
  line: 2,
  date: '10/05/2027',
  time: '09:00',
  accounts: 'Página',
  caption: 'Invasão',
};

export const ISOLATION_CASES: IsolationCase[] = [
  { method: 'GET', path: '/locations/:locationId' },
  { method: 'PATCH', path: '/locations/:locationId', body: { name: 'Invadida' } },
  { method: 'POST', path: '/locations/:locationId/archive' },
  { method: 'POST', path: '/locations/:locationId/unarchive' },
  { method: 'GET', path: '/locations/:locationId/members' },
  { method: 'PUT', path: '/locations/:locationId/members/:userId', body: { role: 'MANAGER' } },
  { method: 'DELETE', path: '/locations/:locationId/members/:userId' },
  {
    method: 'POST',
    path: '/locations/:locationId/assets/uploads',
    body: { fileName: 'invasao.jpg', mime: 'image/jpeg', sizeBytes: 10 },
  },
  { method: 'POST', path: '/locations/:locationId/assets/:assetId/complete' },
  { method: 'GET', path: '/locations/:locationId/assets' },
  { method: 'GET', path: '/locations/:locationId/assets/:assetId' },
  { method: 'DELETE', path: '/locations/:locationId/assets/:assetId' },
  { method: 'GET', path: '/locations/:locationId/social-accounts' },
  { method: 'GET', path: '/locations/:locationId/integration-status' },
  { method: 'GET', path: '/locations/:locationId/social-providers' },
  {
    method: 'POST',
    path: '/locations/:locationId/social-oauth/start',
    body: { provider: 'META_FACEBOOK' },
  },
  { method: 'GET', path: '/locations/:locationId/social-grants/:grantId/candidates' },
  {
    method: 'POST',
    path: '/locations/:locationId/social-grants/:grantId/confirm',
    body: { externalIds: ['fake-facebook'] },
  },
  { method: 'DELETE', path: '/locations/:locationId/social-grants/:grantId' },
  { method: 'POST', path: '/locations/:locationId/social-accounts/:accountId/reconnect', body: {} },
  { method: 'GET', path: '/locations/:locationId/social-accounts/:accountId/disconnect-preview' },
  { method: 'POST', path: '/locations/:locationId/social-accounts/:accountId/disconnect' },
  { method: 'GET', path: '/locations/:locationId/connect-invites' },
  {
    method: 'POST',
    path: '/locations/:locationId/connect-invites',
    body: { platforms: ['INSTAGRAM'], validityDays: 7 },
  },
  { method: 'POST', path: '/locations/:locationId/connect-invites/:inviteId/revoke' },
  { method: 'GET', path: '/locations/:locationId/posts' },
  { method: 'GET', path: '/locations/:locationId/posts/calendar' },
  { method: 'GET', path: '/locations/:locationId/posts/conflicts' },
  { method: 'GET', path: '/locations/:locationId/posts/ids' },
  { method: 'GET', path: '/locations/:locationId/metrics/overview' },
  { method: 'GET', path: '/locations/:locationId/metrics/daily' },
  { method: 'GET', path: '/locations/:locationId/metrics/posts' },
  { method: 'GET', path: '/locations/:locationId/metrics/posts.csv' },
  // Spec 12 (CAT-06.2): "Desempenho por".
  { method: 'GET', path: '/locations/:locationId/metrics/breakdown' },
  { method: 'GET', path: '/locations/:locationId/best-times' },
  // Spec 07 (REL-05.2): relatório mensal e envio.
  { method: 'GET', path: '/locations/:locationId/reports/monthly' },
  { method: 'POST', path: '/locations/:locationId/reports/monthly/send', body: { month: '2026-11' } },
  { method: 'GET', path: '/locations/:locationId/report-settings' },
  {
    method: 'PUT',
    path: '/locations/:locationId/report-settings',
    body: { enabled: true, recipients: ['invasao@clinica.example'] },
  },
  // Spec 13 (MTA-04.2): metas, alertas e progresso.
  { method: 'GET', path: '/locations/:locationId/goals' },
  {
    method: 'PUT',
    path: '/locations/:locationId/goals',
    body: {
      goals: [{ metric: 'POSTS', target: 8 }],
      alerts: {
        noPostsEnabled: true,
        noPostsDays: 5,
        engagementDropEnabled: true,
        engagementDropPct: 30,
        goalsBehindEnabled: true,
      },
    },
  },
  { method: 'GET', path: '/locations/:locationId/goals/progress' },
  {
    method: 'POST',
    path: '/locations/:locationId/posts/bulk',
    body: { action: 'CANCEL', postIds: ['00000000-0000-4000-8000-000000000000'] },
  },
  { method: 'GET', path: '/locations/:locationId/posts/:postId' },
  {
    method: 'POST',
    path: '/locations/:locationId/posts',
    body: {
      caption: 'Invasão',
      targets: [{ accountId: '00000000-0000-4000-8000-000000000000', format: 'TEXT' }],
    },
  },
  {
    method: 'PATCH',
    path: '/locations/:locationId/posts/:postId',
    body: { version: 1, caption: 'Invadido' },
  },
  {
    method: 'POST',
    path: '/locations/:locationId/posts/:postId/schedule',
    body: { at: '2027-05-10T15:00:00Z' },
  },
  { method: 'POST', path: '/locations/:locationId/posts/:postId/cancel' },
  { method: 'DELETE', path: '/locations/:locationId/posts/:postId' },
  { method: 'POST', path: '/locations/:locationId/posts/:postId/targets/:targetId/retry' },
  {
    method: 'POST',
    path: '/locations/:locationId/posts/:postId/targets/:targetId/resolve',
    body: { action: 'CANCEL' },
  },
  {
    method: 'POST',
    path: '/locations/:locationId/imports/preview',
    body: { rows: [IMPORT_ROW] },
  },
  {
    method: 'POST',
    path: '/locations/:locationId/imports',
    body: { fileName: 'invasao.csv', mode: 'DRAFTS', rows: [IMPORT_ROW] },
  },
  { method: 'GET', path: '/locations/:locationId/imports' },
  { method: 'POST', path: '/locations/:locationId/imports/:importId/undo' },
  {
    method: 'PUT',
    path: '/locations/:locationId/series/:seriesId',
    body: { fromPostId: '00000000-0000-4000-8000-000000000000' },
  },
  {
    method: 'POST',
    path: '/locations/:locationId/series/:seriesId/end',
    body: { fromPostId: '00000000-0000-4000-8000-000000000000' },
  },
  // Spec 08 (APR-06.2): aprovação interna.
  {
    method: 'POST',
    path: '/locations/:locationId/posts/:postId/approval',
    body: { action: 'SUBMIT', version: 1 },
  },
  { method: 'GET', path: '/locations/:locationId/posts/:postId/approval-events' },
  { method: 'PUT', path: '/locations/:locationId/approval-mode', body: { mode: 'INTERNAL' } },
  // Spec 08 (link de aprovação do cliente).
  { method: 'GET', path: '/locations/:locationId/approval-links' },
  {
    method: 'POST',
    path: '/locations/:locationId/approval-links',
    body: { fromDate: '2027-05-01', toDate: '2027-05-31' },
  },
  { method: 'POST', path: '/locations/:locationId/approval-links/:linkId/revoke' },
  // Spec 11 (FIL-05.2): filas evergreen.
  { method: 'GET', path: '/locations/:locationId/queues' },
  {
    method: 'POST',
    path: '/locations/:locationId/queues',
    body: { name: 'Invasão', slots: [{ weekday: 1, time: '09:00' }] },
  },
  { method: 'GET', path: '/locations/:locationId/queues/:queueId' },
  { method: 'PATCH', path: '/locations/:locationId/queues/:queueId', body: { name: 'Invadida' } },
  { method: 'DELETE', path: '/locations/:locationId/queues/:queueId' },
  { method: 'POST', path: '/locations/:locationId/queues/:queueId/pause' },
  { method: 'POST', path: '/locations/:locationId/queues/:queueId/resume' },
  { method: 'GET', path: '/locations/:locationId/queues/:queueId/plan' },
  {
    method: 'POST',
    path: '/locations/:locationId/queues/:queueId/items',
    body: { fromPostId: '00000000-0000-4000-8000-000000000000', removeSource: false },
  },
  {
    method: 'PUT',
    path: '/locations/:locationId/queues/:queueId/items/order',
    body: { itemIds: ['00000000-0000-4000-8000-000000000000'] },
  },
  { method: 'GET', path: '/locations/:locationId/queues/:queueId/items/:itemId' },
  {
    method: 'PUT',
    path: '/locations/:locationId/queues/:queueId/items/:itemId',
    body: { version: 1, caption: 'Invasão' },
  },
  { method: 'DELETE', path: '/locations/:locationId/queues/:queueId/items/:itemId' },
  {
    method: 'PUT',
    path: '/locations/:locationId/queues/:queueId/items/:itemId/labels',
    body: { categoryId: null, tagIds: [] },
  },
  // Spec 12 (CAT-06.2): categorias, tags e marcação dos posts.
  { method: 'GET', path: '/locations/:locationId/categories' },
  { method: 'POST', path: '/locations/:locationId/categories', body: { name: 'Invasão', color: 'RED' } },
  { method: 'PATCH', path: '/locations/:locationId/categories/:categoryId', body: { name: 'Invadida' } },
  { method: 'DELETE', path: '/locations/:locationId/categories/:categoryId' },
  { method: 'GET', path: '/locations/:locationId/tags' },
  { method: 'POST', path: '/locations/:locationId/tags', body: { name: 'invasao' } },
  { method: 'POST', path: '/locations/:locationId/tags/resolve', body: { names: ['invasao'] } },
  { method: 'PATCH', path: '/locations/:locationId/tags/:tagId', body: { name: 'invadida' } },
  { method: 'DELETE', path: '/locations/:locationId/tags/:tagId' },
  {
    method: 'PUT',
    path: '/locations/:locationId/posts/:postId/labels',
    body: { categoryId: null, tagIds: [] },
  },
  // Spec 15 (HIS-05.2): importação do histórico das redes.
  {
    method: 'POST',
    path: '/locations/:locationId/social-accounts/:accountId/history-imports',
    body: { months: 12 },
  },
  { method: 'POST', path: '/locations/:locationId/history-imports', body: { months: 12 } },
  { method: 'GET', path: '/locations/:locationId/history-imports' },
  { method: 'POST', path: '/locations/:locationId/history-imports/:importId/cancel' },
];
