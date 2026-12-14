import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import type { GrantCandidates, IntegrationStatus, LocationRole, SocialAccountDto } from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';
import { OAUTH_RETURN_KEY } from '../oauth-return';

const goToExternal = vi.hoisted(() => vi.fn());
vi.mock('@/lib/external-navigation', () => ({ goToExternal }));
const toastError = vi.hoisted(() => vi.fn());
const toastSuccess = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError, success: toastSuccess } }));

const base = `/locations/${LOCATION_A}`;
const URL_CONTAS = `/l/${LOCATION_A}/contas`;
const GRANT = 'f0f0f0f0-f0f0-4f0f-8f0f-f0f0f0f0f0f0';
const URL_SELECAO = `${URL_CONTAS}/selecionar/${GRANT}`;

const active: SocialAccountDto = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  platform: 'FACEBOOK',
  type: 'FACEBOOK_PAGE',
  authProvider: 'META_FACEBOOK',
  name: 'Página Alfa',
  username: null,
  avatarUrl: null,
  status: 'ACTIVE',
  statusReason: null,
  statusReasonLabel: null,
  connectedAt: '2026-11-30T12:00:00.000Z',
  connectedBy: { kind: 'user', name: 'Ana Souza' },
  validity: { kind: 'auto' },
  needsAttention: false,
  canComment: true,
};
const disconnected: SocialAccountDto = {
  ...active,
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  name: 'Página antiga',
  status: 'DISCONNECTED',
  validity: null,
};
const noAttention: IntegrationStatus = {
  counts: { ACTIVE: 1, NEEDS_REAUTH: 0, DISCONNECTED: 0 },
  actionRequired: [],
};

const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

const candidates = (expiresAt = inMinutes(30)): GrantCandidates => ({
  provider: 'META_FACEBOOK',
  expiresAt,
  candidates: [
    {
      externalId: 'page-1',
      platform: 'FACEBOOK',
      type: 'FACEBOOK_PAGE',
      name: 'Clínica Alfa',
      username: null,
      pictureUrl: 'http://media.test/locations/a/pending/0',
      availability: 'AVAILABLE',
    },
    {
      externalId: 'ig-1',
      platform: 'INSTAGRAM',
      type: 'INSTAGRAM_BUSINESS',
      name: 'Clínica Alfa',
      username: 'clinica.alfa',
      pictureUrl: null,
      availability: 'AVAILABLE',
    },
    {
      externalId: 'page-2',
      platform: 'FACEBOOK',
      type: 'FACEBOOK_PAGE',
      name: 'Página Beta',
      username: null,
      pictureUrl: null,
      availability: 'CONNECTED_ELSEWHERE',
      elsewhereLocationName: 'Clínica Beta',
    },
    {
      externalId: 'page-3',
      platform: 'FACEBOOK',
      type: 'FACEBOOK_PAGE',
      name: 'Página Gama',
      username: null,
      pictureUrl: null,
      availability: 'CONNECTED_ELSEWHERE',
    },
    {
      externalId: 'ig-2',
      platform: 'INSTAGRAM',
      type: 'INSTAGRAM_BUSINESS',
      name: 'Já aqui',
      username: 'ja.aqui',
      pictureUrl: null,
      availability: 'CONNECTED_HERE',
    },
    {
      externalId: 'ig-3',
      platform: 'INSTAGRAM',
      type: 'INSTAGRAM_CREATOR',
      name: 'Perfil pessoal',
      username: 'pessoal',
      pictureUrl: null,
      availability: 'NOT_SUPPORTED',
      reasonLabel: 'Mude a conta para profissional nas configurações do Instagram',
    },
  ],
});

type Handlers = Record<string, (req: MockRequest) => Response | Promise<Response>>;

function handlers(
  extra: Handlers = {},
  { accounts = [active], role = 'MANAGER' }: { accounts?: SocialAccountDto[]; role?: LocationRole } = {},
): Handlers {
  return {
    [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', role)),
    [`GET ${base}/social-accounts`]: () => json(accounts),
    [`GET ${base}/integration-status`]: () => json(noAttention),
    [`GET ${base}/social-providers`]: () => json([]),
    [`GET ${base}/social-grants/${GRANT}/candidates`]: () => json(candidates()),
    ...extra,
  };
}

const item = (name: RegExp | string) => screen.getByRole('checkbox', { name });

beforeEach(() => {
  goToExternal.mockReset();
  toastError.mockReset();
  toastSuccess.mockReset();
  sessionStorage.clear();
  signIn('MEMBER');
});

describe('retorno do OAuth', () => {
  const comeBack = (query: string) => {
    sessionStorage.setItem(OAUTH_RETURN_KEY, JSON.stringify({ kind: 'location', locationId: LOCATION_A }));
    return renderApp(`/conexao/retorno?${query}`);
  };

  it('[CON-01.2] com ?grant vai para a seleção e consome o retorno guardado', async () => {
    mockApi(handlers());
    const { router } = comeBack(`grant=${GRANT}`);

    expect(await screen.findByRole('heading', { level: 1, name: 'Escolha as contas' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(URL_SELECAO);
    expect(sessionStorage.getItem(OAUTH_RETURN_KEY)).toBeNull();
  });

  it('[CON-07.1] com ?reconectada volta às contas e avisa', async () => {
    mockApi(handlers());
    const { router } = comeBack(`reconectada=${active.id}`);

    expect(await screen.findByText('Conta reconectada. O acesso foi renovado.')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(URL_CONTAS);
  });

  it.each([
    ['OAUTH_DENIED', '[CON-01.5]', 'A conexão foi cancelada. Nada foi alterado.'],
    ['OAUTH_STATE_INVALID', '[CON-01.9]', 'O pedido de conexão venceu ou já foi usado. Conecte de novo.'],
    ['PLATFORM_UNAVAILABLE', '[CON-01.9]', 'A rede não respondeu. Tente de novo em alguns minutos.'],
    [
      'RECONNECT_ACCOUNT_MISMATCH',
      '[CON-07.2]',
      'Este login não tem acesso à conta que você queria reconectar.',
    ],
    ['ACCOUNT_ALREADY_CONNECTED', '[CON-03.2]', 'Esta conta já está conectada em outra sub-conta.'],
    ['INTERNAL_ERROR', '[CON-01.9]', 'Não foi possível concluir a conexão. Tente de novo.'],
  ])('%s %s volta às contas com a mensagem em pt-BR', async (code, _id, message) => {
    mockApi(handlers());
    const { router } = comeBack(`erro=${code}`);

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(URL_CONTAS);
  });

  it('[CON-01.6] diz quais permissões faltaram', async () => {
    mockApi(handlers());
    comeBack('erro=OAUTH_SCOPES_MISSING&rede=META_FACEBOOK&faltam=pages_manage_posts,read_insights');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Faltaram permissões. Conecte de novo e aceite todas as pedidas.');
    expect(alert).toHaveTextContent('Permissões que faltaram: pages_manage_posts, read_insights.');
  });

  it('[CON-01.7] explica o motivo provável da rede quando não há conta elegível', async () => {
    mockApi(handlers());
    comeBack('erro=NO_ELIGIBLE_ACCOUNTS&rede=META_INSTAGRAM');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Nenhuma conta que possa ser conectada foi encontrada.');
    expect(alert).toHaveTextContent('Mude a conta para profissional nas configurações do Instagram.');
  });

  it('[CON-01.9] sem retorno guardado nesta aba vai para / com a mensagem', async () => {
    signIn('OWNER');
    mockApi({});
    const { router } = renderApp(`/conexao/retorno?grant=${GRANT}`);

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        'Não encontramos uma conexão em andamento nesta aba. Abra as contas da sub-conta e conecte de novo.',
      ),
    );
    await waitFor(() => expect(router.state.location.pathname).not.toBe('/conexao/retorno'));
    expect(router.state.location.pathname.startsWith('/l/')).toBe(false);
  });
});

describe('seleção das contas', () => {
  it('[CON-01.2] [CON-02.3] [CON-01.4] agrupa por tipo, separa Página e Instagram e explica os desabilitados', async () => {
    mockApi(handlers());
    renderApp(URL_SELECAO);

    const pages = await screen.findByRole('group', { name: 'Páginas do Facebook' });
    const business = screen.getByRole('group', { name: 'Contas comerciais do Instagram' });
    expect(within(pages).getByRole('checkbox', { name: /Clínica Alfa/ })).toBeEnabled();
    expect(within(business).getByRole('checkbox', { name: /Clínica Alfa/ })).toBeEnabled();

    expect(item(/Página Beta/)).toBeDisabled();
    expect(item(/Página Beta/)).toHaveAccessibleDescription('Já conectada na sub-conta Clínica Beta');
    // Sem acesso à outra sub-conta, o nome dela não aparece (CON-03.2).
    expect(item(/Página Gama/)).toHaveAccessibleDescription('Já conectada em outra sub-conta');
    expect(item(/Já aqui/)).toHaveAccessibleDescription('Já conectada nesta sub-conta');
    expect(item(/Perfil pessoal/)).toHaveAccessibleDescription(
      'Mude a conta para profissional nas configurações do Instagram',
    );
    expect(screen.getByRole('button', { name: 'Conectar' })).toBeDisabled();
  });

  it('[CON-01.8] mostra o tempo restante dos 30 min', async () => {
    mockApi(handlers());
    renderApp(URL_SELECAO);
    const timer = await screen.findByRole('timer');
    expect(timer.textContent).toMatch(/^(30:00|29:5\d)$/);
  });

  it('[CON-01.3] confirma as escolhidas e volta às contas', async () => {
    let accounts = [active];
    const { calls } = mockApi(
      handlers({
        [`GET ${base}/social-accounts`]: () => json(accounts),
        [`POST ${base}/social-grants/${GRANT}/confirm`]: () => {
          accounts = [
            active,
            { ...active, id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', name: 'Clínica Alfa' },
          ];
          return json(accounts, 201);
        },
      }),
    );
    const { router } = renderApp(URL_SELECAO);
    const user = userEvent.setup();

    const pages = await screen.findByRole('group', { name: 'Páginas do Facebook' });
    await user.click(within(pages).getByRole('checkbox', { name: /Clínica Alfa/ }));
    await user.click(
      within(screen.getByRole('group', { name: 'Contas comerciais do Instagram' })).getByRole('checkbox', {
        name: /Clínica Alfa/,
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Conectar 2 contas' }));

    expect(await screen.findByText('2 contas conectadas.')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(URL_CONTAS);
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ externalIds: ['page-1', 'ig-1'] });
  });

  it('[CON-03.2] [CON-03.3] um 409 desmarca a conta recusada e explica', async () => {
    mockApi(
      handlers({
        [`POST ${base}/social-grants/${GRANT}/confirm`]: () =>
          apiError(409, 'ACCOUNT_ALREADY_CONNECTED', 'Esta conta já está conectada em outra sub-conta', {
            accounts: [{ externalId: 'ig-1', locationName: 'Clínica Beta' }],
          }),
      }),
    );
    renderApp(URL_SELECAO);
    const user = userEvent.setup();

    const pages = await screen.findByRole('group', { name: 'Páginas do Facebook' });
    const page = within(pages).getByRole('checkbox', { name: /Clínica Alfa/ });
    const ig = within(screen.getByRole('group', { name: 'Contas comerciais do Instagram' })).getByRole(
      'checkbox',
      { name: /Clínica Alfa/ },
    );
    await user.click(page);
    await user.click(ig);
    await user.click(screen.getByRole('button', { name: 'Conectar 2 contas' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Clínica Alfa (na sub-conta Clínica Beta) já está conectada em outra sub-conta.',
    );
    expect(ig).not.toBeChecked();
    expect(page).toBeChecked();
    expect(screen.getByRole('button', { name: 'Conectar 1 conta' })).toBeEnabled();
  });

  it('[CON-02.4] mostra a instrução quando a rede recusa o tipo da conta', async () => {
    mockApi(
      handlers({
        [`POST ${base}/social-grants/${GRANT}/confirm`]: () =>
          apiError(422, 'ACCOUNT_TYPE_NOT_SUPPORTED', 'Mude a conta para profissional'),
      }),
    );
    renderApp(URL_SELECAO);
    const user = userEvent.setup();

    const pages = await screen.findByRole('group', { name: 'Páginas do Facebook' });
    await user.click(within(pages).getByRole('checkbox', { name: /Clínica Alfa/ }));
    await user.click(screen.getByRole('button', { name: 'Conectar 1 conta' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Mude a conta para profissional');
  });

  it('[CON-01.8] um 410 na confirmação volta à lista com "A autorização venceu"', async () => {
    mockApi(
      handlers({
        [`POST ${base}/social-grants/${GRANT}/confirm`]: () => apiError(410, 'OAUTH_GRANT_EXPIRED'),
      }),
    );
    const { router } = renderApp(URL_SELECAO);
    const user = userEvent.setup();

    const pages = await screen.findByRole('group', { name: 'Páginas do Facebook' });
    await user.click(within(pages).getByRole('checkbox', { name: /Clínica Alfa/ }));
    await user.click(screen.getByRole('button', { name: 'Conectar 1 conta' }));

    expect(await screen.findByText('A autorização venceu. Conecte de novo.')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(URL_CONTAS);
  });

  it('[CON-01.8] um 410 ao abrir a seleção volta à lista', async () => {
    mockApi(
      handlers({
        [`GET ${base}/social-grants/${GRANT}/candidates`]: () => apiError(410, 'OAUTH_GRANT_EXPIRED'),
      }),
    );
    const { router } = renderApp(URL_SELECAO);

    expect(await screen.findByText('A autorização venceu. Conecte de novo.')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(URL_CONTAS);
  });

  it('[CON-01.8] quando o tempo acaba, volta à lista', async () => {
    mockApi(
      handlers({
        [`GET ${base}/social-grants/${GRANT}/candidates`]: () => json(candidates(inMinutes(-1))),
      }),
    );
    const { router } = renderApp(URL_SELECAO);

    expect(await screen.findByText('A autorização venceu. Conecte de novo.')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(URL_CONTAS);
  });

  it('[CON-01.5] "Cancelar" descarta o grant e volta à lista sem criar nada', async () => {
    const { calls } = mockApi(
      handlers({ [`DELETE ${base}/social-grants/${GRANT}`]: () => new Response(null, { status: 204 }) }),
    );
    const { router } = renderApp(URL_SELECAO);

    await userEvent.click(await screen.findByRole('button', { name: 'Cancelar' }));

    expect(await screen.findByText('A conexão foi cancelada. Nada foi alterado.')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(URL_CONTAS);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('[CON-NF7] a seleção não tem violações de acessibilidade', async () => {
    mockApi(handlers());
    const { container } = renderApp(URL_SELECAO);
    await screen.findByRole('group', { name: 'Páginas do Facebook' });

    const { violations } = await axe(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((v) => v.id)).toEqual([]);
  });
});

describe('reconectar e desconectar', () => {
  const openMenu = async (name: string) => {
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: `Ações de ${name}` }));
    return { user, menu: await screen.findByRole('menu') };
  };

  it('[CON-08.1] [CON-08.2] [AGE-09.5] pede confirmação com a contagem e a explicação, e desconecta', async () => {
    let accounts = [active];
    const { calls } = mockApi(
      handlers({
        [`GET ${base}/social-accounts`]: () => json(accounts),
        [`GET ${base}/social-accounts/${active.id}/disconnect-preview`]: () =>
          json({ scheduledPostsCount: 3 }),
        [`POST ${base}/social-accounts/${active.id}/disconnect`]: () => {
          accounts = [{ ...active, status: 'DISCONNECTED', validity: null }];
          return json(accounts[0]);
        },
      }),
    );
    renderApp(URL_CONTAS);

    const { user, menu } = await openMenu('Página Alfa');
    await user.click(within(menu).getByRole('menuitem', { name: 'Desconectar' }));

    const dialog = await screen.findByRole('alertdialog', { name: 'Desconectar Página Alfa?' });
    expect(
      await within(dialog).findByText('3 posts agendados ficarão retidos até reconectar.'),
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent('remova também o app nas configurações de apps conectados do Facebook');
    const { violations } = await axe(dialog, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((v) => v.id)).toEqual([]);

    await user.click(within(dialog).getByRole('button', { name: 'Desconectar' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(toastSuccess).toHaveBeenCalledWith('Página Alfa foi desconectada.');
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    // A lista é recarregada e mostra o novo status.
    expect(await screen.findByText('Desconectada')).toBeInTheDocument();
  });

  it('[AGE-09.5] sem posts agendados ou retidos, o aviso de retenção some', async () => {
    mockApi(
      handlers({
        [`GET ${base}/social-accounts/${active.id}/disconnect-preview`]: () =>
          json({ scheduledPostsCount: 0 }),
      }),
    );
    renderApp(URL_CONTAS);

    const { user, menu } = await openMenu('Página Alfa');
    await user.click(within(menu).getByRole('menuitem', { name: 'Desconectar' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(await within(dialog).findByText('Nenhum post agendado para esta conta.')).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent(/retid/);
  });

  it('[CON-08.1] "Cancelar" fecha sem desconectar', async () => {
    const { calls } = mockApi(
      handlers({
        [`GET ${base}/social-accounts/${active.id}/disconnect-preview`]: () =>
          json({ scheduledPostsCount: 1 }),
      }),
    );
    renderApp(URL_CONTAS);

    const { user, menu } = await openMenu('Página Alfa');
    await user.click(within(menu).getByRole('menuitem', { name: 'Desconectar' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(
      await within(dialog).findByText('1 post agendado ficará retido até reconectar.'),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('[CON-07.1] [CON-07.3] "Reconectar" no menu vale para a conta desconectada, que não oferece desconectar', async () => {
    const { calls } = mockApi(
      handlers(
        {
          [`POST ${base}/social-accounts/${disconnected.id}/reconnect`]: () =>
            json({ authorizeUrl: 'https://www.facebook.com/dialog/oauth?state=r' }),
        },
        { accounts: [disconnected] },
      ),
    );
    renderApp(URL_CONTAS);

    const { user, menu } = await openMenu('Página antiga');
    expect(within(menu).queryByRole('menuitem', { name: 'Desconectar' })).not.toBeInTheDocument();
    await user.click(within(menu).getByRole('menuitem', { name: 'Reconectar' }));

    await waitFor(() =>
      expect(goToExternal).toHaveBeenCalledWith('https://www.facebook.com/dialog/oauth?state=r'),
    );
    expect(calls.find((c) => c.method === 'POST')?.path).toBe(
      `${base}/social-accounts/${disconnected.id}/reconnect`,
    );
    expect(JSON.parse(sessionStorage.getItem(OAUTH_RETURN_KEY) ?? 'null')).toEqual({
      kind: 'location',
      locationId: LOCATION_A,
    });
  });

  it.each<LocationRole>(['EDITOR', 'VIEWER'])(
    '[CON-04.5] %s não vê o menu de ações da conta',
    async (role) => {
      mockApi(handlers({}, { role }));
      renderApp(URL_CONTAS);
      await screen.findByText('Página Alfa');
      expect(screen.queryByRole('button', { name: /Ações de/ })).not.toBeInTheDocument();
    },
  );
});
