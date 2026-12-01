import { Navigate, type RouteObject } from 'react-router';
import { RequireAuth, RequirePermission, TOTP_SETUP_PATH } from '@/components/guards';
import { NotFound } from '@/components/not-found';
import { LocationRoute } from '@/features/location/location-context';
import { AppLayout } from '@/layouts/AppLayout';
import { DEFAULT_LOCATION_SECTION } from '@/layouts/navigation';
import { HomeRedirect } from '@/pages/home-redirect';
import { PlaceholderPage, PublicPlaceholderPage } from '@/pages/placeholder';

/** Rotas da spec 00 (design, Front). As telas provisórias são trocadas nas tarefas 18 a 20. */
export const routes: RouteObject[] = [
  { path: '/login', element: <PublicPlaceholderPage title="Entrar" /> },
  { path: '/login/2fa', element: <PublicPlaceholderPage title="Código de verificação" /> },
  { path: '/convite', element: <PublicPlaceholderPage title="Aceitar convite" /> },
  {
    element: <RequireAuth />,
    children: [
      {
        path: TOTP_SETUP_PATH,
        element: <PublicPlaceholderPage title="Configurar verificação em duas etapas" />,
      },
      {
        element: <AppLayout />,
        children: [
          { index: true, element: <HomeRedirect /> },
          {
            path: 'agencia/sub-contas',
            element: (
              <RequirePermission permission="LOCATIONS_MANAGE">
                <PlaceholderPage title="Sub-contas" />
              </RequirePermission>
            ),
          },
          {
            path: 'agencia/usuarios',
            element: (
              <RequirePermission permission="USERS_MANAGE">
                <PlaceholderPage title="Usuários" />
              </RequirePermission>
            ),
          },
          {
            path: 'agencia/auditoria',
            element: (
              <RequirePermission permission="AUDIT_VIEW">
                <PlaceholderPage title="Auditoria" />
              </RequirePermission>
            ),
          },
          {
            path: 'l/:locationId',
            element: <LocationRoute />,
            children: [
              { index: true, element: <Navigate to={DEFAULT_LOCATION_SECTION} replace /> },
              {
                path: 'midia',
                element: (
                  <RequirePermission permission="MEDIA_VIEW">
                    <PlaceholderPage title="Mídia" />
                  </RequirePermission>
                ),
              },
              {
                path: 'configuracoes',
                element: (
                  <RequirePermission permission="LOCATION_VIEW">
                    <PlaceholderPage title="Configurações" />
                  </RequirePermission>
                ),
              },
              { path: '*', element: <NotFound /> },
            ],
          },
          { path: 'conta', element: <PlaceholderPage title="Minha conta" /> },
          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
];
