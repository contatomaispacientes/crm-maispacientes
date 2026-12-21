import { Navigate, type RouteObject } from 'react-router';
import { RequireAuth, RequirePermission, TOTP_SETUP_PATH } from '@/components/guards';
import { NotFound } from '@/components/not-found';
import { PublicApprovalPage } from '@/features/approvals/public-approval-page';
import { ApprovalLinksPage } from '@/features/approvals/approval-links-page';
import { AccountsPage } from '@/features/connections/accounts-page';
import { CalendarPage } from '@/features/posts/calendar/calendar-page';
import { OAuthReturnPage } from '@/features/connections/oauth-return-page';
import {
  PublicDonePage,
  PublicInvitePage,
  PublicSelectPage,
} from '@/features/connections/public-invite-pages';
import { SelectAccountsPage } from '@/features/connections/select-accounts-page';
import { DataDeletionPage, PrivacyPage, TermsPage } from '@/features/legal/legal-pages';
import { ImportPage } from '@/features/imports/import-page';
import { LabelsPage } from '@/features/labels/labels-page';
import { LocationRoute } from '@/features/location/location-context';
import { QueuePage } from '@/features/queues/queue-page';
import { QueuesPage } from '@/features/queues/queues-page';
import { NotificationsPage } from '@/features/notifications/notifications-page';
import { StatisticsPage } from '@/features/metrics/statistics-page';
import { EditPostPage, NewPostPage } from '@/features/posts/composer/composer-page';
import { QueueItemComposerPage } from '@/features/queues/queue-item-composer-page';
import { AppLayout } from '@/layouts/AppLayout';
import { DEFAULT_LOCATION_SECTION } from '@/layouts/navigation';
import { IntegrationsPage } from '@/features/mcp/integrations-page';
import { McpConsentPage } from '@/features/mcp/consent-page';
import { AuditPage } from '@/pages/agency/audit-page';
import { LocationsPage } from '@/pages/agency/locations-page';
import { OverviewPage } from '@/pages/agency/overview-page';
import { UsersPage } from '@/pages/agency/users-page';
import { HomeRedirect } from '@/pages/home-redirect';
import { AccountPage } from '@/pages/auth/account-page';
import { InvitePage } from '@/pages/auth/invite-page';
import { LoginPage } from '@/pages/auth/login-page';
import { TotpLoginPage } from '@/pages/auth/totp-login-page';
import { TotpSetupPage } from '@/pages/auth/totp-setup-page';
import { MediaPage } from '@/pages/location/media-page';
import { SettingsPage } from '@/pages/location/settings-page';

/** Rotas da spec 00 (design, Front).  */
export const routes: RouteObject[] = [
  { path: '/login', element: <LoginPage /> },
  { path: '/login/2fa', element: <TotpLoginPage /> },
  { path: '/convite', element: <InvitePage /> },
  // Público: a rede devolve a pessoa aqui; a rota de destino é que exige sessão (spec 01, Front).
  { path: '/conexao/retorno', element: <OAuthReturnPage /> },
  // Página pública do convite: o cliente conecta as próprias redes sem login (CON-10).
  { path: '/conectar', element: <PublicInvitePage /> },
  { path: '/conectar/selecionar/:grantId', element: <PublicSelectPage /> },
  { path: '/conectar/concluido', element: <PublicDonePage /> },
  // Página pública do link de aprovação: o cliente aprova ou pede ajuste sem login (APR-03.4).
  { path: '/aprovar', element: <PublicApprovalPage /> },
  // Páginas legais públicas, exigidas pelas revisões das redes (Meta).
  { path: '/privacidade', element: <PrivacyPage /> },
  { path: '/termos', element: <TermsPage /> },
  { path: '/exclusao-de-dados', element: <DataDeletionPage /> },
  {
    element: <RequireAuth />,
    children: [
      { path: TOTP_SETUP_PATH, element: <TotpSetupPage /> },
      // Spec 14 (MCP-01.3): consentimento do conector, fora de /l/:locationId e sem o menu.
      { path: 'mcp/autorizar', element: <McpConsentPage /> },
      {
        element: <AppLayout />,
        children: [
          { index: true, element: <HomeRedirect /> },
          // Spec 07 (REL-01): só sessão; cada sub-conta vem filtrada pela API (REL-05.1).
          { path: 'agencia/visao-geral', element: <OverviewPage /> },
          {
            path: 'agencia/sub-contas',
            element: (
              <RequirePermission permission="LOCATIONS_MANAGE">
                <LocationsPage />
              </RequirePermission>
            ),
          },
          {
            path: 'agencia/usuarios',
            element: (
              <RequirePermission permission="USERS_MANAGE">
                <UsersPage />
              </RequirePermission>
            ),
          },
          {
            // Spec 14 (MCP-01.7): só OWNER e ADMIN.
            path: 'agencia/integracoes',
            element: (
              <RequirePermission permission="USERS_MANAGE">
                <IntegrationsPage />
              </RequirePermission>
            ),
          },
          {
            path: 'agencia/auditoria',
            element: (
              <RequirePermission permission="AUDIT_VIEW">
                <AuditPage />
              </RequirePermission>
            ),
          },
          {
            path: 'l/:locationId',
            element: <LocationRoute />,
            children: [
              { index: true, element: <Navigate to={DEFAULT_LOCATION_SECTION} replace /> },
              {
                path: 'calendario',
                element: (
                  <RequirePermission permission="POSTS_VIEW">
                    <CalendarPage />
                  </RequirePermission>
                ),
              },
              {
                path: 'aprovacoes',
                element: (
                  <RequirePermission permission="POSTS_VIEW">
                    <ApprovalLinksPage />
                  </RequirePermission>
                ),
              },
              // Spec 11 (FIL-05.1): ver exige POSTS_VIEW; as escritas somem sem POSTS_PUBLISH.
              {
                path: 'filas',
                element: (
                  <RequirePermission permission="POSTS_VIEW">
                    <QueuesPage />
                  </RequirePermission>
                ),
              },
              {
                path: 'filas/:queueId',
                element: (
                  <RequirePermission permission="POSTS_VIEW">
                    <QueuePage />
                  </RequirePermission>
                ),
              },
              // Spec 12 (CAT-06.1): ver exige POSTS_VIEW; as escritas somem conforme a permissão.
              {
                path: 'categorias',
                element: (
                  <RequirePermission permission="POSTS_VIEW">
                    <LabelsPage />
                  </RequirePermission>
                ),
              },
              {
                path: 'importar',
                element: (
                  <RequirePermission permission="POSTS_EDIT">
                    <ImportPage />
                  </RequirePermission>
                ),
              },
              {
                path: 'estatisticas',
                element: (
                  <RequirePermission permission="METRICS_VIEW">
                    <StatisticsPage />
                  </RequirePermission>
                ),
              },
              {
                path: 'midia',
                element: (
                  <RequirePermission permission="MEDIA_VIEW">
                    <MediaPage />
                  </RequirePermission>
                ),
              },
              {
                path: 'contas',
                element: (
                  <RequirePermission permission="SOCIAL_ACCOUNTS_VIEW">
                    <AccountsPage />
                  </RequirePermission>
                ),
              },
              {
                path: 'contas/selecionar/:grantId',
                element: (
                  <RequirePermission permission="SOCIAL_ACCOUNTS_MANAGE">
                    <SelectAccountsPage />
                  </RequirePermission>
                ),
              },
              {
                path: 'posts/novo',
                element: (
                  <RequirePermission permission="POSTS_EDIT">
                    <NewPostPage />
                  </RequirePermission>
                ),
              },
              {
                path: 'posts/:postId',
                element: (
                  <RequirePermission permission="POSTS_VIEW">
                    <EditPostPage />
                  </RequirePermission>
                ),
              },
              {
                // Spec 11 (FIL-02.4): composer do item da fila; editar exige POSTS_PUBLISH no formulário.
                path: 'filas/:queueId/itens/:itemId',
                element: (
                  <RequirePermission permission="POSTS_VIEW">
                    <QueueItemComposerPage />
                  </RequirePermission>
                ),
              },
              {
                path: 'configuracoes',
                element: (
                  <RequirePermission permission="LOCATION_VIEW">
                    <SettingsPage />
                  </RequirePermission>
                ),
              },
              { path: '*', element: <NotFound /> },
            ],
          },
          { path: 'conta', element: <AccountPage /> },
          // Spec 09 (NOT-01.5): notificações de todas as sub-contas que a pessoa acessa.
          { path: 'notificacoes', element: <NotificationsPage /> },
          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
];
