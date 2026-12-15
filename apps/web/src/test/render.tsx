import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AgencyRole, AuthUser, LocationDetailDto, LocationRole } from '@crmsociais/shared';
import { resetSessionForTests } from '@/lib/auth';
import { routes as appRoutes } from '@/router';

export const LOCATION_A = '11111111-1111-4111-8111-111111111111';
export const LOCATION_B = '22222222-2222-4222-8222-222222222222';

export function user(agencyRole: AgencyRole = 'OWNER'): AuthUser {
  return {
    id: '99999999-9999-4999-8999-999999999999',
    name: 'Ana Souza',
    email: 'ana@exemplo.com',
    agencyRole,
  };
}

export function location(id: string, name: string, myRole: LocationRole = 'MANAGER'): LocationDetailDto {
  return {
    id,
    name,
    timezone: 'America/Sao_Paulo',
    status: 'ACTIVE',
    createdAt: '2026-11-30T12:00:00.000Z',
    myRole,
    approvalMode: 'NONE',
  };
}

/** Sessão autenticada em memória, como depois do login. */
export function signIn(agencyRole: AgencyRole = 'OWNER', token = 'token-1') {
  resetSessionForTests({ status: 'authenticated', user: user(agencyRole), token });
}

export function testQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
}

/** O app inteiro (rotas reais) numa rota inicial. */
export function renderApp(
  path: string | { pathname: string; state: unknown },
  routes: RouteObject[] = appRoutes,
) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const client = testQueryClient();
  const utils = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...utils, router, client };
}

export function renderWithClient(node: ReactNode) {
  const client = testQueryClient();
  return { ...render(<QueryClientProvider client={client}>{node}</QueryClientProvider>), client };
}
