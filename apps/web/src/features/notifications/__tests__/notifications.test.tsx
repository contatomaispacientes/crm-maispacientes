import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { focusManager } from '@tanstack/react-query';
import { axe } from 'vitest-axe';
import type {
  LocationDto,
  NotificationDto,
  NotificationListResponse,
  NotificationPreferencesDto,
  Paginated,
} from '@crmsociais/shared';
import { json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, LOCATION_B, location, renderApp, signIn } from '@/test/render';
import { relativeTime } from '../notification-item';

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast, Toaster: () => null }));

const AXE_OPTIONS = { rules: { 'color-contrast': { enabled: false } } };
const POST_ID = '33333333-3333-4333-8333-333333333333';
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function requested(n: number, overrides: Partial<NotificationDto> = {}): NotificationDto {
  return {
    id: uuid(n),
    kind: 'APPROVAL_REQUESTED',
    locationId: LOCATION_A,
    locationName: 'Clínica Alfa',
    data: { postId: POST_ID, actorName: `Pessoa ${n}` },
    readAt: null,
    createdAt: ago(5 + n),
    ...overrides,
  } as NotificationDto;
}

const changes: NotificationDto = {
  id: uuid(900),
  kind: 'CLIENT_CHANGES_REQUESTED',
  locationId: LOCATION_B,
  locationName: 'Clínica Beta',
  data: { postId: POST_ID, linkId: uuid(901), clientName: null, excerpt: 'Trocar a foto' },
  readAt: null,
  createdAt: ago(5),
};
const expiring: NotificationDto = {
  id: uuid(902),
  kind: 'ACCOUNT_EXPIRING',
  locationId: LOCATION_B,
  locationName: 'Clínica Beta',
  data: { accountId: uuid(903), accountName: 'Dra. Beta', days: 3 },
  readAt: '2026-12-14T10:00:00.000Z',
  createdAt: ago(3 * 60),
};

interface Setup {
  count?: () => number;
  list?: (req: MockRequest) => NotificationListResponse;
  prefs?: NotificationPreferencesDto;
}

function setup({
  count = () => 3,
  list = () => ({ items: [changes, expiring], nextCursor: null }),
  prefs,
}: Setup = {}) {
  const locations: LocationDto[] = [
    location(LOCATION_A, 'Clínica Alfa'),
    location(LOCATION_B, 'Clínica Beta'),
  ];
  let saved: NotificationPreferencesDto = prefs ?? { emailDisabled: [] };
  return mockApi({
    'GET /me/notifications/unread-count': () => json({ count: count() }),
    'GET /me/notifications': (req) => json(list(req)),
    'POST /me/notifications/read-all': () => new Response(null, { status: 204 }),
    [`POST /me/notifications/${changes.id}/read`]: () => new Response(null, { status: 204 }),
    'GET /me/notification-preferences': () => json(saved),
    'PUT /me/notification-preferences': (req) => {
      saved = req.body as NotificationPreferencesDto;
      return json(saved);
    },
    'GET /locations': () =>
      json({ items: locations, page: 1, pageSize: 50, total: 2 } satisfies Paginated<LocationDto>),
    [`GET /locations/${LOCATION_A}`]: () => json(location(LOCATION_A, 'Clínica Alfa')),
    [`GET /locations/${LOCATION_B}`]: () => json(location(LOCATION_B, 'Clínica Beta')),
    'GET /auth/me': () =>
      json({
        user: { id: uuid(1), name: 'Ana Souza', email: 'ana@exemplo.com', agencyRole: 'OWNER' },
        agencyRole: 'OWNER',
        totpEnabled: true,
        totpRequired: true,
      }),
    'GET /agency/overview': () =>
      json({
        range: { from: '2026-11-16', to: '2026-12-15', previousFrom: '2026-10-17', previousTo: '2026-11-15' },
        items: [],
      }),
  });
}

const countCalls = (calls: MockRequest[]) =>
  calls.filter((c) => c.method === 'GET' && c.path === '/me/notifications/unread-count').length;
const listCalls = (calls: MockRequest[]) =>
  calls.filter((c) => c.method === 'GET' && c.path === '/me/notifications');

async function openBell(user: ReturnType<typeof userEvent.setup>, label: RegExp | string = /^Notificações/) {
  await user.click(await screen.findByRole('button', { name: label }));
  return within(await screen.findByRole('dialog'));
}

afterEach(() => {
  vi.useRealTimers();
  focusManager.setFocused(undefined);
});

describe('sino: contagem', () => {
  it('[NOT-01.1] mostra a quantidade de não lidas no selo e no nome acessível', async () => {
    signIn('OWNER');
    setup({ count: () => 3 });
    renderApp('/agencia/visao-geral');

    const bell = await screen.findByRole('button', { name: 'Notificações, 3 não lidas' });
    expect(within(bell).getByTestId('notification-badge')).toHaveTextContent('3');
  });

  it('[NOT-01.1] acima de 99, o selo diz "99+"', async () => {
    signIn('OWNER');
    setup({ count: () => 150 });
    renderApp('/agencia/visao-geral');

    const bell = await screen.findByRole('button', { name: 'Notificações, mais de 99 não lidas' });
    expect(within(bell).getByTestId('notification-badge')).toHaveTextContent('99+');
  });

  it('[NOT-01.1] sem não lidas, não há selo', async () => {
    signIn('OWNER');
    setup({ count: () => 0 });
    renderApp('/agencia/visao-geral');

    const bell = await screen.findByRole('button', { name: 'Notificações, nenhuma não lida' });
    expect(within(bell).queryByTestId('notification-badge')).not.toBeInTheDocument();
  });

  it('[NOT-01.1] consulta de novo a cada 60 s e ao voltar à aba', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    signIn('OWNER');
    let count = 1;
    const { calls } = setup({ count: () => count });
    renderApp('/agencia/visao-geral');
    await screen.findByRole('button', { name: 'Notificações, 1 não lida' });
    expect(countCalls(calls)).toBe(1);

    count = 4;
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(await screen.findByRole('button', { name: 'Notificações, 4 não lidas' })).toBeInTheDocument();
    expect(countCalls(calls)).toBe(2);

    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(countCalls(calls)).toBe(3));
  });

  it('[NOT-01.1] com a aba oculta, não consulta', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    signIn('OWNER');
    const { calls } = setup();
    renderApp('/agencia/visao-geral');
    await screen.findByRole('button', { name: 'Notificações, 3 não lidas' });

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(() => vi.advanceTimersByTimeAsync(180_000));
    expect(countCalls(calls)).toBe(1);
    visibility.mockRestore();
  });
});

describe('sino: lista', () => {
  it('[NOT-01.2] abre com as 20 mais recentes: título, sub-conta, quando e não lida em destaque', async () => {
    const user = userEvent.setup();
    signIn('OWNER');
    const { calls } = setup();
    renderApp('/agencia/visao-geral');

    const panel = await openBell(user, 'Notificações, 3 não lidas');
    const items = await panel.findAllByRole('listitem');
    expect(items).toHaveLength(2);

    expect(items[0]).toHaveTextContent('O cliente pediu ajuste num post');
    expect(items[0]).toHaveTextContent('“Trocar a foto”');
    expect(items[0]).toHaveTextContent('Clínica Beta · há 5 min');
    expect(items[0]).toHaveTextContent('(não lida)');
    expect(items[1]).toHaveTextContent('Dra. Beta vence em 3 dias');
    expect(items[1]).toHaveTextContent('há 3 h');
    expect(items[1]).not.toHaveTextContent('(não lida)');

    const [request] = listCalls(calls);
    expect(request?.query.get('limit')).toBe('20');
    expect(request?.query.get('unread')).toBeNull();
  });

  it('[NOT-01.3] clicar marca como lida e leva ao composer do post', async () => {
    const user = userEvent.setup();
    signIn('OWNER');
    let count = 3;
    const { calls } = setup({ count: () => count });
    const { router } = renderApp('/agencia/visao-geral');

    const panel = await openBell(user, 'Notificações, 3 não lidas');
    count = 2;
    await user.click(await panel.findByRole('button', { name: /O cliente pediu ajuste/ }));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_B}/posts/${POST_ID}`));
    expect(calls.some((c) => c.method === 'POST' && c.path === `/me/notifications/${changes.id}/read`)).toBe(
      true,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Notificações, 2 não lidas' })).toBeInTheDocument();
  });

  it('[NOT-01.3] notificação já lida navega sem marcar de novo', async () => {
    const user = userEvent.setup();
    signIn('OWNER');
    const { calls } = setup();
    const { router } = renderApp('/agencia/visao-geral');

    const panel = await openBell(user, 'Notificações, 3 não lidas');
    await user.click(await panel.findByRole('button', { name: /Dra\. Beta vence/ }));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_B}/contas`));
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('[NOT-01.4] "Marcar todas como lidas" zera a contagem e atualiza a lista', async () => {
    const user = userEvent.setup();
    signIn('OWNER');
    let count = 3;
    let items = [changes, expiring];
    const { calls } = setup({ count: () => count, list: () => ({ items, nextCursor: null }) });
    renderApp('/agencia/visao-geral');

    const panel = await openBell(user, 'Notificações, 3 não lidas');
    await panel.findAllByRole('listitem');
    count = 0;
    items = items.map((item) => ({ ...item, readAt: '2026-12-15T12:00:00.000Z' }));
    await user.click(panel.getByRole('button', { name: 'Marcar todas como lidas' }));

    expect(calls.some((c) => c.method === 'POST' && c.path === '/me/notifications/read-all')).toBe(true);
    expect(await screen.findByRole('button', { name: 'Notificações, nenhuma não lida' })).toBeInTheDocument();
    await waitFor(() => expect(panel.queryByText('(não lida)')).not.toBeInTheDocument());
    expect(panel.getByRole('button', { name: 'Marcar todas como lidas' })).toBeDisabled();
  });

  it('[NOT-01.2] setas do teclado andam pela lista e Enter abre', async () => {
    const user = userEvent.setup();
    signIn('OWNER');
    setup();
    const { router } = renderApp('/agencia/visao-geral');

    const panel = await openBell(user, 'Notificações, 3 não lidas');
    const first = await panel.findByRole('button', { name: /O cliente pediu ajuste/ });
    first.focus();
    await user.keyboard('{ArrowDown}');
    expect(panel.getByRole('button', { name: /Dra\. Beta vence/ })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(first).toHaveFocus();
    await user.keyboard('{Enter}');

    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_B}/posts/${POST_ID}`));
  });

  it('[NOT-01.5] "Ver todas" leva à página de notificações', async () => {
    const user = userEvent.setup();
    signIn('OWNER');
    setup();
    const { router } = renderApp('/agencia/visao-geral');

    const panel = await openBell(user, 'Notificações, 3 não lidas');
    await user.click(panel.getByRole('link', { name: 'Ver todas' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/notificacoes'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Notificações' })).toBeInTheDocument();
  });

  it('[NOT-01.2] sino aberto sem violações do axe', async () => {
    const user = userEvent.setup();
    signIn('OWNER');
    setup();
    renderApp('/agencia/visao-geral');

    await openBell(user, 'Notificações, 3 não lidas');
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findAllByRole('listitem');
    const { violations } = await axe(dialog, AXE_OPTIONS);
    expect(violations).toEqual([]);
  });
});

describe('página /notificacoes', () => {
  const firstPage = Array.from({ length: 20 }, (_, i) => requested(i + 1));

  it('[NOT-01.5] lista paginada por cursor com "Carregar mais"', async () => {
    const user = userEvent.setup();
    signIn('MEMBER');
    const { calls } = setup({
      list: (req) =>
        req.query.get('cursor') === 'pagina-2'
          ? { items: [expiring], nextCursor: null }
          : { items: firstPage, nextCursor: 'pagina-2' },
    });
    renderApp('/notificacoes');

    const region = await screen.findByRole('region', { name: 'Lista de notificações' });
    await waitFor(() => expect(within(region).getAllByRole('listitem')).toHaveLength(20));
    expect(within(region).getAllByRole('listitem')[0]).toHaveTextContent(
      'Pessoa 1 enviou um post para aprovação',
    );

    await user.click(within(region).getByRole('button', { name: 'Carregar mais' }));

    await waitFor(() => expect(within(region).getAllByRole('listitem')).toHaveLength(21));
    expect(within(region).getAllByRole('listitem')[20]).toHaveTextContent('Dra. Beta vence em 3 dias');
    expect(within(region).queryByRole('button', { name: 'Carregar mais' })).not.toBeInTheDocument();
    const pageCalls = listCalls(calls);
    expect(pageCalls.at(-1)?.query.get('cursor')).toBe('pagina-2');
    expect(pageCalls.at(-1)?.query.get('limit')).toBe('20');
  });

  it('[NOT-01.5] o filtro "Só não lidas" consulta com unread=true e fica na URL', async () => {
    const user = userEvent.setup();
    signIn('OWNER');
    const { calls } = setup({
      list: (req) =>
        req.query.get('unread') === 'true'
          ? { items: [changes], nextCursor: null }
          : { items: [changes, expiring], nextCursor: null },
    });
    const { router } = renderApp('/notificacoes');
    const region = await screen.findByRole('region', { name: 'Lista de notificações' });
    await waitFor(() => expect(within(region).getAllByRole('listitem')).toHaveLength(2));

    await user.click(screen.getByRole('switch', { name: 'Só não lidas' }));

    await waitFor(() => expect(within(region).getAllByRole('listitem')).toHaveLength(1));
    expect(listCalls(calls).at(-1)?.query.get('unread')).toBe('true');
    expect(router.state.location.search).toBe('?nao-lidas=1');
  });

  it('[NOT-01.5] sem notificações não lidas, mostra o estado vazio', async () => {
    signIn('OWNER');
    setup({ list: () => ({ items: [], nextCursor: null }) });
    renderApp('/notificacoes?nao-lidas=1');

    expect(await screen.findByRole('heading', { name: 'Nenhuma notificação não lida' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Só não lidas' })).toBeChecked();
  });

  it('[NOT-01.3] clicar na página marca como lida e navega', async () => {
    const user = userEvent.setup();
    signIn('OWNER');
    const { calls } = setup();
    const { router } = renderApp('/notificacoes');

    const region = await screen.findByRole('region', { name: 'Lista de notificações' });
    await user.click(await within(region).findByRole('button', { name: /O cliente pediu ajuste/ }));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_B}/posts/${POST_ID}`));
    expect(calls.some((c) => c.path === `/me/notifications/${changes.id}/read`)).toBe(true);
  });

  it('[NOT-01.5] página sem violações do axe', async () => {
    signIn('OWNER');
    setup();
    const { container } = renderApp('/notificacoes');
    const region = await screen.findByRole('region', { name: 'Lista de notificações' });
    await within(region).findAllByRole('listitem');

    const { violations } = await axe(container, AXE_OPTIONS);
    expect(violations).toEqual([]);
  });
});

describe('preferências de e-mail em /conta', () => {
  it('[NOT-04.1] mostra os quatro grupos, ligados menos os desligados', async () => {
    signIn('OWNER');
    setup({ prefs: { emailDisabled: ['REPORTS'] } });
    renderApp('/conta');

    const section = await screen.findByRole('region', { name: 'Notificações por e-mail' });
    const approval = await within(section).findByRole('switch', { name: 'Aprovação' });
    expect(approval).toBeChecked();
    expect(approval).toHaveAccessibleDescription(
      'Posts enviados para aprovação e decisões da equipe ou do cliente.',
    );
    expect(within(section).getByRole('switch', { name: 'Publicação' })).toBeChecked();
    expect(within(section).getByRole('switch', { name: 'Conexões' })).toBeChecked();
    expect(within(section).getByRole('switch', { name: 'Relatórios' })).not.toBeChecked();
  });

  it('[NOT-04.1] desligar e religar um grupo salva com PUT', async () => {
    const user = userEvent.setup();
    signIn('MEMBER');
    const { calls } = setup({ prefs: { emailDisabled: ['REPORTS'] } });
    renderApp('/conta');
    const section = await screen.findByRole('region', { name: 'Notificações por e-mail' });

    await user.click(await within(section).findByRole('switch', { name: 'Aprovação' }));
    await waitFor(() => expect(within(section).getByRole('switch', { name: 'Aprovação' })).toBeEnabled());
    expect(within(section).getByRole('switch', { name: 'Aprovação' })).not.toBeChecked();

    await user.click(within(section).getByRole('switch', { name: 'Relatórios' }));
    await waitFor(() => expect(within(section).getByRole('switch', { name: 'Relatórios' })).toBeChecked());

    const puts = calls.filter((c) => c.method === 'PUT' && c.path === '/me/notification-preferences');
    expect(puts.map((c) => c.body)).toEqual([
      { emailDisabled: ['REPORTS', 'APPROVAL'] },
      { emailDisabled: ['APPROVAL'] },
    ]);
    expect(toast.success).toHaveBeenCalledWith('Preferências de e-mail salvas.');
  });

  it('[NOT-04.1] bloco de preferências sem violações do axe', async () => {
    signIn('OWNER');
    setup();
    renderApp('/conta');
    const section = await screen.findByRole('region', { name: 'Notificações por e-mail' });
    await within(section).findByRole('switch', { name: 'Aprovação' });

    const { violations } = await axe(section, AXE_OPTIONS);
    expect(violations).toEqual([]);
  });
});

const noPosts: NotificationDto = {
  id: uuid(910),
  kind: 'NO_POSTS_SCHEDULED',
  locationId: LOCATION_A,
  locationName: 'Clínica Alfa',
  data: { days: 5 },
  readAt: '2026-12-14T10:00:00.000Z',
  createdAt: ago(10),
};
const engagementDrop: NotificationDto = {
  id: uuid(911),
  kind: 'ENGAGEMENT_DROP',
  locationId: LOCATION_A,
  locationName: 'Clínica Alfa',
  data: { month: '2026-11', previousRate: 4, rate: 2.5, dropPct: 37.5 },
  readAt: '2026-12-14T10:00:00.000Z',
  createdAt: ago(20),
};
const goalsBehind: NotificationDto = {
  id: uuid(912),
  kind: 'GOALS_BEHIND',
  locationId: LOCATION_B,
  locationName: 'Clínica Beta',
  data: {
    month: '2026-12',
    goals: [
      { metric: 'POSTS', current: 3, target: 8 },
      { metric: 'ENGAGEMENT_RATE', current: 1.5, target: 3 },
    ],
  },
  readAt: '2026-12-14T10:00:00.000Z',
  createdAt: ago(30),
};

describe('alertas de metas (spec 13)', () => {
  it('[MTA-03.4] as preferências de e-mail mostram o grupo "Alertas", ligado por padrão', async () => {
    signIn('OWNER');
    setup();
    renderApp('/conta');

    const section = await screen.findByRole('region', { name: 'Notificações por e-mail' });
    const alerts = await within(section).findByRole('switch', { name: 'Alertas' });
    expect(alerts).toBeChecked();
    expect(alerts).toHaveAccessibleDescription(
      'Sub-conta sem posts agendados, queda de engajamento e metas abaixo do ritmo.',
    );
  });

  it('[MTA-03.4] desligar "Alertas" salva o grupo ALERTS', async () => {
    const user = userEvent.setup();
    signIn('MEMBER');
    const { calls } = setup();
    renderApp('/conta');
    const section = await screen.findByRole('region', { name: 'Notificações por e-mail' });

    await user.click(await within(section).findByRole('switch', { name: 'Alertas' }));
    await waitFor(() => expect(within(section).getByRole('switch', { name: 'Alertas' })).not.toBeChecked());
    const put = calls.find((c) => c.method === 'PUT' && c.path === '/me/notification-preferences');
    expect(put?.body).toEqual({ emailDisabled: ['ALERTS'] });
  });

  it('[MTA-03.4] os três alertas aparecem no sino com título e detalhe', async () => {
    const user = userEvent.setup();
    signIn('OWNER');
    setup({ list: () => ({ items: [noPosts, engagementDrop, goalsBehind], nextCursor: null }) });
    renderApp('/agencia/visao-geral');

    const panel = await openBell(user, 'Notificações, 3 não lidas');
    const items = await panel.findAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Sem posts agendados para os próximos 5 dias');
    expect(items[0]).toHaveTextContent('Clínica Alfa');
    expect(items[1]).toHaveTextContent('A taxa de engajamento caiu 38% em novembro de 2026');
    expect(items[1]).toHaveTextContent('De 4% no mês anterior para 2,5%');
    expect(items[2]).toHaveTextContent('2 metas abaixo do ritmo em dezembro de 2026');
    expect(items[2]).toHaveTextContent('Posts publicados: 3 de 8 · Taxa de engajamento: 1,5% de 3%');
  });

  it('[MTA-03.4] "Sem posts agendados" leva ao calendário; os outros, às Estatísticas', async () => {
    const user = userEvent.setup();
    signIn('OWNER');
    setup({ list: () => ({ items: [noPosts, goalsBehind], nextCursor: null }) });
    const { router } = renderApp('/agencia/visao-geral');

    let panel = await openBell(user, 'Notificações, 3 não lidas');
    await user.click(await panel.findByRole('button', { name: /Sem posts agendados/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/calendario`));

    panel = await openBell(user);
    await user.click(await panel.findByRole('button', { name: /metas abaixo do ritmo/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_B}/estatisticas`));
  });
});

describe('tempo relativo', () => {
  it('[NOT-01.2] em pt-BR, de "agora" a dias; depois de uma semana, a data', () => {
    const now = Date.parse('2026-12-15T12:00:00.000Z');
    expect(relativeTime('2026-12-15T11:59:40.000Z', now)).toBe('agora');
    expect(relativeTime('2026-12-15T11:55:00.000Z', now)).toBe('há 5 min');
    expect(relativeTime('2026-12-15T09:00:00.000Z', now)).toBe('há 3 h');
    expect(relativeTime('2026-12-14T12:00:00.000Z', now)).toBe('há 1 dia');
    expect(relativeTime('2026-12-12T12:00:00.000Z', now)).toBe('há 3 dias');
    expect(relativeTime('2026-12-01T12:00:00.000Z', now)).toBe('01/12/2026');
  });
});
