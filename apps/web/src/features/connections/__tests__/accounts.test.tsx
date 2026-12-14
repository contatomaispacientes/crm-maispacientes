import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import type {
  IntegrationStatus,
  LocationRole,
  ProviderAvailability,
  SocialAccountDto,
} from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';
import { OAUTH_RETURN_KEY } from '../oauth-return';

const goToExternal = vi.hoisted(() => vi.fn());
vi.mock('@/lib/external-navigation', () => ({ goToExternal }));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }));

const base = `/locations/${LOCATION_A}`;
const URL_CONTAS = `/l/${LOCATION_A}/contas`;

const active: SocialAccountDto = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  platform: 'FACEBOOK',
  type: 'FACEBOOK_PAGE',
  authProvider: 'META_FACEBOOK',
  name: 'Página Alfa',
  username: null,
  avatarUrl: 'http://media.test/locations/a/social-accounts/1/avatar',
  status: 'ACTIVE',
  statusReason: null,
  statusReasonLabel: null,
  connectedAt: '2026-11-30T12:00:00.000Z',
  connectedBy: { kind: 'user', name: 'Ana Souza' },
  validity: { kind: 'auto' },
  needsAttention: false,
  canComment: true,
};
const expiring: SocialAccountDto = {
  ...active,
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  platform: 'INSTAGRAM',
  type: 'INSTAGRAM_BUSINESS',
  authProvider: 'META_INSTAGRAM',
  name: 'Dra. Alfa',
  username: 'dra.alfa',
  avatarUrl: null,
  validity: { kind: 'days', days: 5, expiresAt: '2026-12-14T12:00:00.000Z' },
  needsAttention: true,
};
const longValidity: SocialAccountDto = {
  ...active,
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  platform: 'YOUTUBE',
  type: 'YOUTUBE_CHANNEL',
  authProvider: 'GOOGLE',
  name: 'Canal Alfa',
  validity: { kind: 'days', days: 40, expiresAt: '2027-01-18T12:00:00.000Z' },
};
const needsReauth: SocialAccountDto = {
  ...active,
  id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  platform: 'TIKTOK',
  type: 'TIKTOK_PROFILE',
  authProvider: 'TIKTOK',
  name: 'Alfa no TikTok',
  status: 'NEEDS_REAUTH',
  statusReason: 'TOKEN_REVOKED',
  statusReasonLabel: 'O acesso foi removido na rede',
  validity: null,
  connectedBy: { kind: 'invite' },
  needsAttention: true,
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
const attention: IntegrationStatus = {
  counts: { ACTIVE: 1, NEEDS_REAUTH: 1, DISCONNECTED: 0 },
  actionRequired: [
    {
      accountId: needsReauth.id,
      platform: 'TIKTOK',
      name: 'Alfa no TikTok',
      kind: 'NEEDS_REAUTH',
      reasonLabel: 'O acesso foi removido na rede',
    },
    {
      accountId: expiring.id,
      platform: 'INSTAGRAM',
      name: 'Dra. Alfa',
      kind: 'EXPIRING',
      reasonLabel: 'O acesso vence em breve',
      daysLeft: 5,
    },
  ],
};
const providers: ProviderAvailability[] = [
  { provider: 'META_FACEBOOK', configured: true },
  { provider: 'META_INSTAGRAM', configured: true },
  { provider: 'TIKTOK', configured: false },
  { provider: 'GOOGLE', configured: false },
];

function handlers(
  accounts: SocialAccountDto[] | (() => Response),
  {
    role = 'MANAGER',
    status = noAttention,
    extra = {},
  }: {
    role?: LocationRole;
    status?: IntegrationStatus | (() => Response);
    extra?: Record<string, (req: MockRequest) => Response | Promise<Response>>;
  } = {},
) {
  return {
    [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', role)),
    [`GET ${base}/social-accounts`]: typeof accounts === 'function' ? accounts : () => json(accounts),
    [`GET ${base}/integration-status`]: typeof status === 'function' ? status : () => json(status),
    [`GET ${base}/social-providers`]: () => json(providers),
    ...extra,
  };
}

const row = (name: string) => screen.getByText(name).closest('li') as HTMLElement;

beforeEach(() => {
  goToExternal.mockReset();
  toastError.mockReset();
  sessionStorage.clear();
  signIn('MEMBER');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('contas conectadas', () => {
  it('[CON-04.1] [CON-04.6] lista os três status com ícone e texto, rede, tipo, conexão e foto do storage', async () => {
    mockApi(handlers([needsReauth, active, disconnected]));
    renderApp(URL_CONTAS);

    expect(await screen.findByRole('heading', { level: 1, name: 'Contas conectadas' })).toBeInTheDocument();
    await screen.findByText('Página Alfa');
    const ativa = row('Página Alfa');
    expect(within(ativa).getByText('Conectada')).toBeInTheDocument();
    expect(within(ativa).getByText('Facebook · Página')).toBeInTheDocument();
    expect(within(ativa).getByText(/por Ana Souza/)).toBeInTheDocument();
    expect(ativa.querySelector('img')?.getAttribute('src')).toBe(active.avatarUrl);

    const reauth = row('Alfa no TikTok');
    expect(within(reauth).getByText('Precisa reconectar')).toBeInTheDocument();
    expect(within(reauth).getByText('O acesso foi removido na rede')).toBeInTheDocument();
    expect(within(reauth).getByText(/pelo convite do cliente/)).toBeInTheDocument();

    expect(within(row('Página antiga')).getByText('Desconectada')).toBeInTheDocument();
    // Cada selo leva um ícone além do texto (não só cor).
    for (const label of ['Conectada', 'Precisa reconectar', 'Desconectada']) {
      expect(screen.getByText(label).closest('span')?.querySelector('svg')).not.toBeNull();
    }
  });

  it('[CON-04.2] mostra "renovação automática" ou os dias que faltam', async () => {
    mockApi(handlers([active, expiring, longValidity]));
    renderApp(URL_CONTAS);

    await screen.findByText('Página Alfa');
    expect(within(row('Página Alfa')).getByText('Renovação automática')).toBeInTheDocument();
    expect(within(row('Dra. Alfa')).getByText('Vence em 5 dias')).toBeInTheDocument();
    expect(within(row('Canal Alfa')).getByText('Vence em 40 dias')).toBeInTheDocument();
  });

  it('[CON-04.3] destaca vencendo em até 7 dias e NEEDS_REAUTH, com "Reconectar" visível', async () => {
    mockApi(handlers([active, expiring, needsReauth, longValidity]));
    renderApp(URL_CONTAS);
    await screen.findByText('Página Alfa');

    for (const name of ['Dra. Alfa', 'Alfa no TikTok']) {
      expect(row(name)).toHaveAttribute('data-attention', 'true');
      expect(within(row(name)).getByRole('button', { name: `Reconectar ${name}` })).toBeVisible();
    }
    for (const name of ['Página Alfa', 'Canal Alfa']) {
      expect(row(name)).not.toHaveAttribute('data-attention');
      expect(within(row(name)).queryByRole('button', { name: /Reconectar/ })).not.toBeInTheDocument();
    }
  });

  it.each<LocationRole>(['EDITOR', 'VIEWER'])(
    '[CON-04.5] %s vê a lista, sem conectar nem reconectar',
    async (role) => {
      const { calls } = mockApi(handlers([expiring], { role }));
      renderApp(URL_CONTAS);

      expect(await screen.findByText('Dra. Alfa')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Conectar rede/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Reconectar/ })).not.toBeInTheDocument();
      expect(calls.some((c) => c.path.endsWith('/social-providers'))).toBe(false);
    },
  );

  it('[CON-04.5] o menu "Contas" aparece para quem pode ver a lista', async () => {
    mockApi(handlers([active], { role: 'VIEWER' }));
    renderApp(URL_CONTAS);
    const nav = await screen.findByRole('navigation', { name: 'Seções' });
    expect(await within(nav).findByRole('link', { name: 'Contas' })).toHaveAttribute('href', URL_CONTAS);
  });

  it('[CON-01.1] [CON-02.2] conectar guarda o retorno e vai para a tela de consentimento; provedor não configurado fica "em breve"', async () => {
    const { calls } = mockApi(
      handlers([active], {
        extra: {
          [`POST ${base}/social-oauth/start`]: () =>
            json({ authorizeUrl: 'https://www.facebook.com/dialog/oauth?state=s' }),
        },
      }),
    );
    renderApp(URL_CONTAS);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: /Conectar rede/ }));
    const menu = await screen.findByRole('menu');
    await waitFor(() =>
      expect(within(menu).getByRole('menuitem', { name: /TikTok/ })).toHaveAttribute('data-disabled'),
    );
    expect(within(menu).getByRole('menuitem', { name: /TikTok/ })).toHaveTextContent('Em breve');
    expect(within(menu).getByRole('menuitem', { name: /YouTube/ })).toHaveAttribute('data-disabled');
    expect(within(menu).getByRole('menuitem', { name: /Instagram sem Página/ })).not.toHaveAttribute(
      'data-disabled',
    );

    await user.click(within(menu).getByRole('menuitem', { name: /Facebook e Instagram/ }));

    await waitFor(() =>
      expect(goToExternal).toHaveBeenCalledWith('https://www.facebook.com/dialog/oauth?state=s'),
    );
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ provider: 'META_FACEBOOK' });
    expect(JSON.parse(sessionStorage.getItem(OAUTH_RETURN_KEY) ?? 'null')).toEqual({
      kind: 'location',
      locationId: LOCATION_A,
    });
  });

  it('[CON-01.1] erro ao começar a conexão avisa e não sai do app', async () => {
    mockApi(
      handlers([active], {
        extra: { [`POST ${base}/social-oauth/start`]: () => apiError(429, 'RATE_LIMITED') },
      }),
    );
    renderApp(URL_CONTAS);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: /Conectar rede/ }));
    const item = await screen.findByRole('menuitem', { name: /Facebook e Instagram/ });
    await waitFor(() => expect(item).not.toHaveAttribute('data-disabled'));
    await user.click(item);

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith('Muitas tentativas seguidas. Aguarde um instante.'),
    );
    expect(goToExternal).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(OAUTH_RETURN_KEY)).toBeNull();
  });

  it('[CON-04.3] "Reconectar" refaz o caminho do Instagram e vai para a rede', async () => {
    const { calls } = mockApi(
      handlers([expiring], {
        extra: {
          [`POST ${base}/social-accounts/${expiring.id}/reconnect`]: () =>
            json({ authorizeUrl: 'https://www.instagram.com/oauth/authorize?state=r' }),
        },
      }),
    );
    renderApp(URL_CONTAS);

    await userEvent.click(await screen.findByRole('button', { name: 'Reconectar Dra. Alfa' }));

    await waitFor(() =>
      expect(goToExternal).toHaveBeenCalledWith('https://www.instagram.com/oauth/authorize?state=r'),
    );
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ provider: 'META_INSTAGRAM' });
  });

  it('[CON-04.1] estado vazio diz o que fazer e oferece conectar', async () => {
    mockApi(handlers([]));
    renderApp(URL_CONTAS);

    expect(await screen.findByRole('heading', { name: 'Nenhuma conta conectada' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Conectar rede/ })).toHaveLength(2);
  });

  it('[CON-04.1] mostra carregando e, no erro, "Tentar de novo"', async () => {
    let fail = true;
    mockApi(
      handlers(() => (fail ? apiError(503, 'SERVICE_UNAVAILABLE', 'Serviço indisponível') : json([active]))),
    );
    renderApp(URL_CONTAS);

    expect(await screen.findByRole('status')).toHaveTextContent('Carregando');
    expect(await screen.findByRole('alert')).toHaveTextContent('Serviço indisponível');
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByText('Página Alfa')).toBeInTheDocument();
  });

  it('[CON-NF7] a tela de contas não tem violações de acessibilidade', async () => {
    mockApi(handlers([needsReauth, expiring, active, disconnected], { status: attention }));
    const { container } = renderApp(URL_CONTAS);
    await screen.findByText('Página antiga');
    await screen.findByText('2 contas precisam de atenção');

    const { violations } = await axe(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((v) => v.id)).toEqual([]);
  });

  it('[CON-NF7] o menu de conexão funciona pelo teclado', async () => {
    mockApi(handlers([active]));
    renderApp(URL_CONTAS);
    const user = userEvent.setup();

    const trigger = await screen.findByRole('button', { name: /Conectar rede/ });
    trigger.focus();
    await user.keyboard('{Enter}');
    const menu = await screen.findByRole('menu');
    await waitFor(() =>
      expect(within(menu).getByRole('menuitem', { name: /Facebook e Instagram/ })).not.toHaveAttribute(
        'data-disabled',
      ),
    );
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });
});

describe('banner de atenção', () => {
  it('[CON-06.1] [CON-12.1] aparece com o resumo e linka para as contas', async () => {
    // Em outra seção da sub-conta: o banner é da casca, não da tela de contas.
    mockApi(handlers([active], { status: attention }));
    renderApp(`/l/${LOCATION_A}/configuracoes`);

    const banner = await screen.findByRole('region', { name: 'Contas que precisam de atenção' });
    expect(within(banner).getByText('2 contas precisam de atenção')).toBeInTheDocument();
    expect(
      within(banner).getByText(/Alfa no TikTok \(TikTok\): o acesso foi removido na rede e mais 1/),
    ).toBeInTheDocument();
    expect(within(banner).getByRole('link', { name: /Reconectar em Contas/ })).toHaveAttribute(
      'href',
      URL_CONTAS,
    );
  });

  it('[CON-06.1] não aparece sem conta que precise de ação', async () => {
    mockApi(handlers([active]));
    renderApp(URL_CONTAS);
    await screen.findByText('Página Alfa');
    expect(screen.queryByRole('region', { name: 'Contas que precisam de atenção' })).not.toBeInTheDocument();
  });

  it('[CON-06.5] [CON-12.2] consulta a cada 60 s e some quando a conta volta a ACTIVE', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let current: IntegrationStatus = attention;
    const { calls } = mockApi(handlers([active], { status: () => json(current) }));
    renderApp(URL_CONTAS);

    expect(await screen.findByText('2 contas precisam de atenção')).toBeInTheDocument();
    current = noAttention;
    const before = calls.filter((c) => c.path.endsWith('/integration-status')).length;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    await waitFor(() =>
      expect(
        screen.queryByRole('region', { name: 'Contas que precisam de atenção' }),
      ).not.toBeInTheDocument(),
    );
    expect(calls.filter((c) => c.path.endsWith('/integration-status')).length).toBeGreaterThan(before);
  });

  it('[CON-06.1] mostra os dias quando o único aviso é de vencimento', async () => {
    mockApi(
      handlers([expiring], {
        status: {
          counts: { ACTIVE: 1, NEEDS_REAUTH: 0, DISCONNECTED: 0 },
          actionRequired: [attention.actionRequired[1]!],
        },
      }),
    );
    renderApp(URL_CONTAS);
    expect(await screen.findByText('1 conta precisa de atenção')).toBeInTheDocument();
    expect(screen.getByText('Dra. Alfa (Instagram): o acesso vence em 5 dias.')).toBeInTheDocument();
  });
});
