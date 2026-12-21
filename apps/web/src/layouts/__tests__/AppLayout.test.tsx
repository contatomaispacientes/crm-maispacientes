import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LocationDto, LocationRole, Paginated } from '@crmsociais/shared';
import { apiError, json, mockApi } from '@/test/fetch-mock';
import { location, LOCATION_A, LOCATION_B, renderApp, signIn } from '@/test/render';
import { can } from '@crmsociais/shared';
import { Can } from '@/components/guards';
import { switchLocationPath } from '@/layouts/navigation';
import type { RouteObject } from 'react-router';
import { RequireAuth } from '@/components/guards';
import { LocationRoute } from '@/features/location/location-context';
import { AppLayout } from '@/layouts/AppLayout';

function twoLocations(role: LocationRole = 'MANAGER') {
  const items: LocationDto[] = [location(LOCATION_A, 'Clínica Alfa'), location(LOCATION_B, 'Clínica Beta')];
  return mockApi({
    [`GET /locations/${LOCATION_A}`]: () => json(location(LOCATION_A, 'Clínica Alfa', role)),
    [`GET /locations/${LOCATION_B}`]: () => json(location(LOCATION_B, 'Clínica Beta', role)),
    'GET /locations': ({ query }) => {
      const search = query.get('search')?.toLowerCase() ?? '';
      const found = items.filter((item) => item.name.toLowerCase().includes(search));
      return json({
        items: found,
        page: 1,
        pageSize: 50,
        total: found.length,
      } satisfies Paginated<LocationDto>);
    },
    'POST /auth/logout': () => new Response(null, { status: 204 }),
    'GET /agency/overview': () =>
      json({
        range: { from: '2026-11-16', to: '2026-12-15', previousFrom: '2026-10-17', previousTo: '2026-11-15' },
        items: [],
      }),
  });
}

/** O menu fixo (desktop). A gaveta só existe depois de aberta. */
async function menu() {
  return within(await screen.findByRole('complementary', { name: 'Menu principal' }));
}

const linkNames = (scope: Awaited<ReturnType<typeof menu>>) =>
  scope.queryAllByRole('link').map((link) => link.textContent);

describe('AppLayout: menu por papel', () => {
  it('[FND-11.5][REL-01.1][CAT-01.1] OWNER vê as seções da sub-conta e da agência, com Visão geral primeiro', async () => {
    signIn('OWNER');
    twoLocations();
    renderApp(`/l/${LOCATION_A}/midia`);
    const nav = await menu();

    await waitFor(() =>
      expect(linkNames(nav)).toEqual([
        'Calendário',
        'Aprovações',
        'Filas',
        'Categorias e tags',
        'Estatísticas',
        'Mídia',
        'Contas',
        'Configurações',
        'Visão geral',
        'Sub-contas',
        'Usuários',
        'Integrações',
        'Auditoria',
      ]),
    );
  });

  it.each<LocationRole>(['MANAGER', 'EDITOR', 'VIEWER'])(
    '[FND-11.5][REL-01.1] MEMBER %s vê da agência só a Visão geral',
    async (role) => {
      signIn('MEMBER');
      twoLocations(role);
      renderApp(`/l/${LOCATION_A}/midia`);
      const nav = await menu();

      await waitFor(() =>
        expect(linkNames(nav)).toEqual([
          'Calendário',
          'Aprovações',
          'Filas',
          'Categorias e tags',
          'Estatísticas',
          'Mídia',
          'Contas',
          'Configurações',
          'Visão geral',
        ]),
      );
    },
  );

  it.each<[LocationRole, boolean]>([
    ['MANAGER', true],
    ['EDITOR', true],
    ['VIEWER', false],
  ])('[FND-11.5] botão que exige envio de mídia para MEMBER %s: visível = %s', async (role, visible) => {
    signIn('MEMBER');
    twoLocations(role);
    const routes: RouteObject[] = [
      {
        element: <RequireAuth />,
        children: [
          {
            element: <AppLayout />,
            children: [
              {
                path: 'l/:locationId',
                element: <LocationRoute />,
                children: [
                  {
                    path: 'midia',
                    element: (
                      <>
                        <h1>Mídia</h1>
                        <Can permission="MEDIA_UPLOAD">
                          <button type="button">Enviar arquivo</button>
                        </Can>
                      </>
                    ),
                  },
                ],
              },
            ],
          },
        ],
      },
    ];
    renderApp(`/l/${LOCATION_A}/midia`, routes);
    await screen.findByRole('heading', { name: 'Mídia' });

    expect(can({ agencyRole: 'MEMBER', locationRole: role }, 'MEDIA_UPLOAD')).toBe(visible);
    expect(Boolean(screen.queryByRole('button', { name: 'Enviar arquivo' }))).toBe(visible);
  });
});

describe('LocationSwitcher', () => {
  it.each(['midia', 'configuracoes'])(
    '[FND-11.3] trocar de sub-conta em /l/A/%s mantém a seção',
    async (section) => {
      const user = userEvent.setup();
      signIn('OWNER');
      twoLocations();
      const { router } = renderApp(`/l/${LOCATION_A}/${section}`);
      const nav = await menu();

      await user.click(await nav.findByRole('button', { name: /Sub-conta atual: Clínica Alfa/ }));
      await user.click(await screen.findByRole('option', { name: /Clínica Beta/ }));

      await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_B}/${section}`));
      expect(await nav.findByRole('button', { name: /Sub-conta atual: Clínica Beta/ })).toBeInTheDocument();
      expect(localStorage.getItem('crmsociais:last-location')).toBe(LOCATION_B);
    },
  );

  it('[FND-11.3] o que vem depois da seção não vai para a outra sub-conta', () => {
    expect(switchLocationPath(`/l/${LOCATION_A}/midia/asset-de-a`, LOCATION_B)).toBe(
      `/l/${LOCATION_B}/midia`,
    );
    expect(switchLocationPath(`/l/${LOCATION_A}/inexistente`, LOCATION_B)).toBe(`/l/${LOCATION_B}/midia`);
    expect(switchLocationPath('/agencia/usuarios', LOCATION_B)).toBe(`/l/${LOCATION_B}/midia`);
  });

  it('[FND-11.2] a busca vai para a API, só entre as sub-contas ativas', async () => {
    const user = userEvent.setup();
    signIn('OWNER');
    const { calls } = twoLocations();
    renderApp(`/l/${LOCATION_A}/midia`);
    const nav = await menu();

    await user.click(await nav.findByRole('button', { name: /Trocar de sub-conta/ }));
    await user.type(await screen.findByRole('combobox', { name: 'Buscar sub-conta' }), 'beta');

    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));
    expect(screen.getByRole('option', { name: /Clínica Beta/ })).toBeInTheDocument();
    const last = calls.filter((call) => call.path === '/locations').at(-1);
    expect(last?.query.get('search')).toBe('beta');
    expect(last?.query.get('status')).toBe('ACTIVE');
  });

  it('[FND-11.6] busca sem resultado e erro no seletor têm mensagem e "Tentar de novo"', async () => {
    const user = userEvent.setup();
    signIn('OWNER');
    let fail = true;
    mockApi({
      'GET /locations': () =>
        fail ? apiError(500, 'INTERNAL_ERROR') : json({ items: [], page: 1, pageSize: 50, total: 0 }),
    });
    renderApp('/agencia/usuarios');
    const nav = await menu();

    await user.click(await nav.findByRole('button', { name: 'Escolher uma sub-conta' }));
    const retry = await screen.findByRole('button', { name: 'Tentar de novo' });
    fail = false;
    await user.click(retry);

    expect(await screen.findByText('Nenhuma sub-conta disponível.')).toBeInTheDocument();
  });
});

describe('AppLayout: gaveta no celular', () => {
  it('[FND-11.2] o botão do menu abre a gaveta com o seletor e as seções; escolher fecha', async () => {
    const user = userEvent.setup();
    signIn('OWNER');
    twoLocations();
    const { router } = renderApp(`/l/${LOCATION_A}/midia`);
    await screen.findByRole('heading', { name: 'Mídia' });

    await user.click(screen.getByRole('button', { name: 'Abrir menu' }));
    const drawer = within(await screen.findByRole('dialog', { name: 'Menu' }));
    expect(drawer.getByRole('button', { name: /Sub-conta atual: Clínica Alfa/ })).toBeInTheDocument();

    await user.click(drawer.getByRole('link', { name: 'Configurações' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument());
    expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/configuracoes`);
  });
});

describe('início (/)', () => {
  it('[FND-11.3] MEMBER volta para a última sub-conta usada', async () => {
    signIn('MEMBER');
    twoLocations();
    localStorage.setItem('crmsociais:last-location', LOCATION_B);

    const { router } = renderApp('/');

    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_B}/midia`));
  });

  it.each(['OWNER', 'ADMIN'] as const)(
    '[REL-01.1] %s abre a Visão geral da agência, mesmo com uma sub-conta usada antes',
    async (role) => {
      signIn(role);
      twoLocations();
      localStorage.setItem('crmsociais:last-location', LOCATION_B);

      const { router } = renderApp('/');

      await waitFor(() => expect(router.state.location.pathname).toBe('/agencia/visao-geral'));
    },
  );

  it('[FND-11.3] sem última, MEMBER vai para a primeira sub-conta liberada', async () => {
    signIn('MEMBER');
    twoLocations('EDITOR');

    const { router } = renderApp('/');

    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/midia`));
  });
});

describe('o cliente atual nunca é ambíguo', () => {
  it('[FND-11.3] Enter logo depois de digitar não abre um resultado da busca anterior', async () => {
    const user = userEvent.setup();
    signIn('OWNER');
    twoLocations();
    const { router } = renderApp(`/l/${LOCATION_B}/midia`);
    const nav = await menu();
    await user.click(await nav.findByRole('button', { name: /Trocar de sub-conta/ }));
    await screen.findByRole('option', { name: /Clínica Alfa/ });

    // A lista antiga começa em "Alfa"; a busca por "beta" ainda não voltou.
    await user.type(screen.getByRole('combobox', { name: 'Buscar sub-conta' }), 'beta{Enter}');

    expect(router.state.location.pathname).toBe(`/l/${LOCATION_B}/midia`);
    expect(screen.queryByText(/Nenhuma sub-conta/)).not.toBeInTheDocument();
    expect(await screen.findByRole('option', { name: /Clínica Beta/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Clínica Alfa/ })).not.toBeInTheDocument();
  });

  it('[FND-11.2] enquanto a sub-conta carrega, o trilho não diz "Escolher…"', async () => {
    signIn('OWNER');
    mockApi({ [`GET /locations/${LOCATION_A}`]: () => new Promise<Response>(() => {}) });
    renderApp(`/l/${LOCATION_A}/midia`);
    const nav = await menu();

    expect(nav.getByRole('button', { name: /Carregando a sub-conta/ })).toBeInTheDocument();
    expect(nav.queryByText('Escolher…')).not.toBeInTheDocument();
    expect(document.title).toBe('Mais Pacientes');
  });

  it('[FND-11.2] se a sub-conta não carregar, o trilho avisa que está indisponível', async () => {
    signIn('OWNER');
    mockApi({ [`GET /locations/${LOCATION_A}`]: () => apiError(500, 'INTERNAL_ERROR') });
    renderApp(`/l/${LOCATION_A}/midia`);
    const nav = await menu();

    expect(await nav.findByText('Sub-conta indisponível')).toBeInTheDocument();
    expect(nav.queryByText('Escolher…')).not.toBeInTheDocument();
  });

  it('[FND-11.8] o título da aba diz a tela e o cliente, e muda na troca', async () => {
    const user = userEvent.setup();
    signIn('OWNER');
    twoLocations();
    renderApp(`/l/${LOCATION_A}/midia`);
    await waitFor(() => expect(document.title).toBe('Mídia · Clínica Alfa · Mais Pacientes'));
    const nav = await menu();

    await user.click(nav.getByRole('button', { name: /Trocar de sub-conta/ }));
    await user.click(await screen.findByRole('option', { name: /Clínica Beta/ }));

    await waitFor(() => expect(document.title).toBe('Mídia · Clínica Beta · Mais Pacientes'));
  });

  it('[FND-11.8] a página 404 tem título principal e título de aba', async () => {
    signIn('OWNER');
    twoLocations();
    renderApp('/nao-existe');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Página não encontrada' }),
    ).toBeInTheDocument();
    expect(document.title).toBe('Página não encontrada · Mais Pacientes');
  });
});
