import { describe, expect, it } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import type { LocationDto, Paginated } from '@crmsociais/shared';
import { get } from '@/lib/api';
import { resetSessionForTests } from '@/lib/auth';
import { apiError, json, mockApi } from '@/test/fetch-mock';
import { location, LOCATION_A, renderApp, signIn } from '@/test/render';

const locationsPage: Paginated<LocationDto> = { items: [], page: 1, pageSize: 20, total: 0 };

describe('RequireAuth', () => {
  it('[FND-11.4] sem sessão, vai ao login guardando a rota de destino', async () => {
    resetSessionForTests({ status: 'anonymous' });
    mockApi({});

    const { router } = renderApp(`/l/${LOCATION_A}/midia?busca=logo`);

    expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(new URLSearchParams(router.state.location.search).get('redirect')).toBe(
      `/l/${LOCATION_A}/midia?busca=logo`,
    );
  });

  it('[FND-11.4] se a renovação falhar no meio do uso, volta ao login com a rota atual', async () => {
    signIn('OWNER');
    mockApi({
      [`GET /locations/${LOCATION_A}`]: () => json(location(LOCATION_A, 'Clínica A')),
      'GET /locations': () => apiError(401, 'UNAUTHORIZED'),
      'POST /auth/refresh': () => apiError(401, 'UNAUTHORIZED'),
    });
    const { router } = renderApp(`/l/${LOCATION_A}/midia`);
    await screen.findByRole('heading', { name: 'Mídia' });

    await act(() => get<Paginated<LocationDto>>('/locations').catch(() => locationsPage));

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe(`?redirect=${encodeURIComponent(`/l/${LOCATION_A}/midia`)}`);
  });

  it('[FND-11.4] sessão de configuração das 2 etapas só abre /configurar-2fa', async () => {
    resetSessionForTests({
      status: 'authenticated',
      scope: 'totp_setup',
      token: 'setup',
      user: { id: 'u', name: 'Ana', email: 'ana@exemplo.com', agencyRole: 'OWNER' },
    });
    mockApi({});

    const { router } = renderApp('/agencia/usuarios');

    expect(
      await screen.findByRole('heading', { name: 'Configurar verificação em duas etapas' }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/configurar-2fa');
  });

  it('[FND-11.4] enquanto a sessão é recuperada, mostra o carregamento e não redireciona', () => {
    resetSessionForTests({ status: 'loading' });
    mockApi({});

    const { router } = renderApp('/agencia/usuarios');

    expect(screen.getByRole('status')).toHaveTextContent('Carregando a sessão…');
    expect(router.state.location.pathname).toBe('/agencia/usuarios');
  });
});

describe('RequirePermission', () => {
  it.each(['/agencia/sub-contas', '/agencia/usuarios', '/agencia/auditoria'])(
    '[FND-11.5] MEMBER em %s vê o 404 da aplicação',
    async (path) => {
      signIn('MEMBER');
      mockApi({});

      renderApp(path);

      expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeInTheDocument();
    },
  );

  it('[FND-11.5] ADMIN abre a tela de usuários', async () => {
    signIn('ADMIN');
    mockApi({});

    renderApp('/agencia/usuarios');

    expect(await screen.findByRole('heading', { name: 'Usuários' })).toBeInTheDocument();
  });

  it('[FND-11.5] sub-conta sem acesso mostra o mesmo 404 de rota inexistente', async () => {
    signIn('MEMBER');
    mockApi({ [`GET /locations/${LOCATION_A}`]: () => apiError(404, 'LOCATION_NOT_FOUND') });
    localStorage.setItem('crmsociais:last-location', LOCATION_A);

    renderApp(`/l/${LOCATION_A}/midia`);

    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeInTheDocument();
    // E o `/` deixa de insistir numa sub-conta que não abre.
    await waitFor(() => expect(localStorage.getItem('crmsociais:last-location')).toBeNull());
  });
});
