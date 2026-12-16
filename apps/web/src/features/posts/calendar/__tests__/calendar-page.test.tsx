import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import type {
  CalendarItem,
  CalendarResponse,
  IntegrationStatus,
  LocationDto,
  Paginated,
  PostSummary,
  SocialAccountDto,
} from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn, user } from '@/test/render';

const base = `/locations/${LOCATION_A}`;
const CALENDAR = `/l/${LOCATION_A}/calendario`;
const ACCOUNT_IG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACCOUNT_FB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const account = (id: string, platform: 'INSTAGRAM' | 'FACEBOOK', name: string): SocialAccountDto => ({
  id,
  platform,
  type: platform === 'INSTAGRAM' ? 'INSTAGRAM_BUSINESS' : 'FACEBOOK_PAGE',
  authProvider: 'META_FACEBOOK',
  name,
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
});
const accounts = [
  account(ACCOUNT_IG, 'INSTAGRAM', 'Dra. Alfa'),
  account(ACCOUNT_FB, 'FACEBOOK', 'Página Alfa'),
];

const scheduled: PostSummary = {
  id: '10000000-0000-4000-8000-000000000001',
  status: 'SCHEDULED',
  // 18:05 em São Paulo, 16:05 em Nova York.
  scheduledAt: '2026-12-14T21:05:00.000Z',
  plannedAt: '2026-12-14T21:05:00.000Z',
  captionPreview: 'Dica de saúde para o verão',
  thumbnailAssetId: 'asset-1',
  thumbnail: { url: 'http://media.test/a.jpg', kind: 'IMAGE' },
  mediaCount: 3,
  targets: [
    { id: 't1', accountId: ACCOUNT_IG, platform: 'INSTAGRAM', status: 'SCHEDULED' },
    { id: 't2', accountId: ACCOUNT_FB, platform: 'FACEBOOK', status: 'FAILED' },
  ],
  createdBy: { id: 'u1', name: 'Ana' },
  updatedAt: '2026-12-10T12:00:00.000Z',
  seriesId: null,
  queueId: null,
  approvalStatus: 'NONE',
};
const video: PostSummary = {
  ...scheduled,
  id: '10000000-0000-4000-8000-000000000002',
  status: 'PUBLISHED',
  scheduledAt: '2026-12-15T11:00:00.000Z',
  captionPreview: '',
  thumbnail: { url: 'http://media.test/v.mp4', kind: 'VIDEO' },
  mediaCount: 1,
  targets: [{ id: 't3', accountId: ACCOUNT_IG, platform: 'INSTAGRAM', status: 'PUBLISHED' }],
};

const calendarItem: CalendarItem = {
  seriesId: null,
  queueId: null,
  approvalStatus: 'NONE',
  id: scheduled.id,
  status: 'SCHEDULED',
  at: scheduled.scheduledAt!,
  isPlanned: false,
  captionPreview: scheduled.captionPreview,
  thumbnail: scheduled.thumbnail,
  mediaCount: 3,
  targets: [
    {
      id: 't1',
      accountId: ACCOUNT_IG,
      platform: 'INSTAGRAM',
      status: 'SCHEDULED',
      holdReason: null,
      failureReason: null,
    },
  ],
  conflict: false,
  reschedulable: true,
};
const calendarResponse: CalendarResponse = {
  timezone: 'America/Sao_Paulo',
  items: [calendarItem],
  truncated: false,
  days: [{ date: '2026-12-14', count: 1 }],
};

const noAttention: IntegrationStatus = {
  counts: { ACTIVE: 2, NEEDS_REAUTH: 0, DISCONNECTED: 0 },
  actionRequired: [],
};

function setup({
  timezone = 'America/Sao_Paulo',
  posts = (): Response => json({ items: [scheduled, video], page: 1, pageSize: 50, total: 2 }),
}: { timezone?: string; posts?: (req: MockRequest) => Response | Promise<Response> } = {}) {
  const loc = { ...location(LOCATION_A, 'Clínica Alfa'), timezone };
  return mockApi({
    [`GET ${base}`]: () => json(loc),
    'GET /locations': () =>
      json({ items: [loc], page: 1, pageSize: 50, total: 1 } satisfies Paginated<LocationDto>),
    [`GET ${base}/social-accounts`]: () => json(accounts),
    [`GET ${base}/integration-status`]: () => json(noAttention),
    [`GET ${base}/posts`]: posts,
    [`GET ${base}/posts/calendar`]: () => json(calendarResponse),
  });
}

const postCalls = (calls: MockRequest[]) => calls.filter((call) => call.path === `${base}/posts`);
const lastPostQuery = (calls: MockRequest[]) => postCalls(calls).at(-1)?.query;
const lastCalendarQuery = (calls: MockRequest[]) =>
  calls.filter((call) => call.path === `${base}/posts/calendar`).at(-1)?.query;
const search = (router: ReturnType<typeof renderApp>['router']) =>
  Object.fromEntries(new URLSearchParams(router.state.location.search));

/** Largura da tela: a Lista vira tabela a partir de 768 px (CMP-NF3). */
function screenWidth(px: number) {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: /min-width:\s*(\d+)px/.test(query) ? px >= Number(/(\d+)px/.exec(query)![1]) : false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList,
  );
}

async function expectNoAxeViolations() {
  // O contraste depende do CSS, que o jsdom não calcula; fica no teste de contraste dos tokens.
  const { violations } = await axe(document.body, { rules: { 'color-contrast': { enabled: false } } });
  expect(violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html.slice(0, 120)) }))).toEqual([]);
}

const viewButton = (name: string) =>
  within(screen.getByRole('group', { name: 'Visão' })).getByRole('button', { name });

beforeEach(() => {
  // Só o relógio é falso: os timers (espera da busca) continuam reais.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
  signIn('OWNER');
  screenWidth(1440);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('calendário: URL ⇄ estado', () => {
  it('[CMP-03.3] abrir a URL mostra a visão, o período e os filtros dela', async () => {
    const { calls } = setup();
    renderApp(
      `${CALENDAR}?visao=semana&data=2026-12-09&status=SCHEDULED,FAILED&contas=${ACCOUNT_IG}&rede=INSTAGRAM&q=dica&pagina=2`,
    );

    await screen.findByRole('heading', { name: '06/12/2026 a 12/12/2026' });
    expect(viewButton('Semana')).toHaveAttribute('aria-pressed', 'true');
    expect(viewButton('Mês')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('combobox', { name: 'Rede' })).toHaveValue('INSTAGRAM');
    expect(screen.getByRole('searchbox', { name: 'Buscar na legenda' })).toHaveValue('dica');
    expect(screen.getByRole('button', { name: 'Status: 2 selecionados' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Contas: 1 selecionado' })).toBeInTheDocument();

    // Na Semana, a grade consulta o calendário (sem página); a página fica na URL para a Lista.
    await waitFor(() => expect(lastCalendarQuery(calls)).toBeDefined());
    expect(Object.fromEntries(lastCalendarQuery(calls)!)).toEqual({
      from: '2026-12-06',
      to: '2026-12-12',
      status: 'SCHEDULED,FAILED',
      accountIds: ACCOUNT_IG,
      platform: 'INSTAGRAM',
      q: 'dica',
    });
  });

  it('[CMP-03.3] mudar visão, período e filtros escreve tudo na URL', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    const { router } = renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);
    await screen.findByRole('heading', { name: 'Dezembro de 2026' });

    await user.click(viewButton('Lista'));
    expect(search(router)).toEqual({ visao: 'lista', data: '2026-12-14' });

    await user.click(screen.getByRole('button', { name: 'Próximo período' }));
    expect(search(router)).toEqual({ visao: 'lista', data: '2027-01-01' });
    await screen.findByRole('heading', { name: 'Janeiro de 2027' });

    await user.selectOptions(screen.getByRole('combobox', { name: 'Rede' }), 'TIKTOK');
    expect(search(router)).toMatchObject({ rede: 'TIKTOK' });

    await user.click(screen.getByRole('button', { name: /^Status/ }));
    await user.click(await screen.findByRole('checkbox', { name: 'Falhou' }));
    await user.click(screen.getByRole('checkbox', { name: 'Retido' }));
    expect(search(router)).toMatchObject({ status: 'FAILED,ON_HOLD' });
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: /^Contas/ }));
    await user.click(await screen.findByRole('checkbox', { name: /Página Alfa/ }));
    expect(search(router)).toEqual({
      visao: 'lista',
      data: '2027-01-01',
      rede: 'TIKTOK',
      status: 'FAILED,ON_HOLD',
      contas: ACCOUNT_FB,
    });
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'Hoje' }));
    expect(search(router)).toMatchObject({ data: '2026-12-14' });

    await waitFor(() =>
      expect(Object.fromEntries(lastPostQuery(calls)!)).toMatchObject({
        from: '2026-12-01',
        to: '2026-12-31',
        platform: 'TIKTOK',
        status: 'FAILED,ON_HOLD',
        accountIds: ACCOUNT_FB,
      }),
    );
  });

  it('[CMP-03.4] filtro inválido e visão desconhecida caem no padrão, sem erro', async () => {
    const { calls } = setup();
    renderApp(`${CALENDAR}?visao=ano&data=31/12/2026&status=QUALQUER&rede=ORKUT&contas=x&q=ab&pagina=zero`);

    await screen.findByRole('heading', { name: 'Dezembro de 2026' });
    expect(viewButton('Mês')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('combobox', { name: 'Rede' })).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Limpar filtros' })).toBeDisabled();
    await screen.findByText('Dica de saúde para o verão');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // O Mês consulta as 6 semanas da grade.
    expect(Object.fromEntries(lastCalendarQuery(calls)!)).toEqual({
      from: '2026-11-29',
      to: '2027-01-09',
    });
  });

  it('[CMP-01.4] sem visão na URL, abre a última que a pessoa usou neste navegador', async () => {
    const user = userEvent.setup();
    setup();
    const first = renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);
    await screen.findByRole('heading', { name: 'Dezembro de 2026' });
    await user.click(viewButton('Semana'));
    first.unmount();

    renderApp(CALENDAR);
    await screen.findByRole('heading', { name: '13/12/2026 a 19/12/2026' });
    expect(viewButton('Semana')).toHaveAttribute('aria-pressed', 'true');
  });

  it('[CMP-01.4] a última visão é de cada usuário: outra pessoa abre em Mês', async () => {
    localStorage.setItem('crm:calendar-view:outro-usuario', 'dia');
    setup();
    renderApp(CALENDAR);
    await screen.findByRole('heading', { name: 'Dezembro de 2026' });
    expect(viewButton('Mês')).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem(`crm:calendar-view:${user().id}`)).toBe('mes');
  });

  it('[CMP-03.5] "Limpar filtros" volta aos padrões e mantém visão e data', async () => {
    const user = userEvent.setup();
    setup();
    const { router } = renderApp(
      `${CALENDAR}?visao=dia&data=2026-12-10&status=FAILED&contas=${ACCOUNT_IG}&rede=FACEBOOK&q=verão&pagina=3`,
    );
    await screen.findByRole('heading', { name: 'Quinta-feira, 10/12/2026' });

    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }));

    expect(search(router)).toEqual({ visao: 'dia', data: '2026-12-10' });
    expect(screen.getByRole('searchbox', { name: 'Buscar na legenda' })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Rede' })).toHaveValue('');
    expect(viewButton('Dia')).toHaveAttribute('aria-pressed', 'true');
  });

  it('[CMP-03.2] a busca espera 300 ms e só vai à URL com 3 caracteres', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    const { router } = renderApp(`${CALENDAR}?visao=lista&data=2026-12-14`);
    const box = await screen.findByRole('searchbox', { name: 'Buscar na legenda' });

    await user.type(box, 'di');
    expect(screen.getByText('Digite ao menos 3 caracteres para buscar.')).toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(search(router).q).toBeUndefined();
    expect(postCalls(calls).some((call) => call.query.has('q'))).toBe(false);

    await user.type(box, 'c');
    // Ainda dentro da espera: a URL não mudou.
    expect(search(router).q).toBeUndefined();
    await waitFor(() => expect(search(router).q).toBe('dic'));
    await waitFor(() => expect(lastPostQuery(calls)?.get('q')).toBe('dic'));

    await user.clear(box);
    await waitFor(() => expect(search(router).q).toBeUndefined());
  });
});

describe('calendário: fuso, formato e Lista', () => {
  it('[CMP-01.3] mostra o fuso da sub-conta e os horários nele, mesmo diferente do navegador', async () => {
    setup({ timezone: 'America/New_York' });
    renderApp(`${CALENDAR}?visao=lista&data=2026-12-14`);

    expect(await screen.findByText('Horários em America/New_York (GMT-05:00)')).toBeInTheDocument();
    expect(await screen.findByText('14/12/2026 16:05')).toBeInTheDocument();
  });

  it('[CMP-01.6] datas em dd/mm/aaaa e horas em 24 h, sem AM/PM', async () => {
    setup();
    renderApp(`${CALENDAR}?visao=lista&data=2026-12-14`);

    expect(await screen.findByText('14/12/2026 18:05')).toBeInTheDocument();
    expect(screen.getByText('15/12/2026 08:00')).toBeInTheDocument();
    expect(screen.getByText('Horários em America/Sao_Paulo (GMT-03:00)')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\b(AM|PM)\b/);
  });

  it('[CMP-01.5] a Lista mostra legenda, miniatura com "+N", status, horário e contas, com paginação', async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      posts: ({ query }) =>
        json({ items: [scheduled, video], page: Number(query.get('page')), pageSize: 50, total: 120 }),
    });
    const { router } = renderApp(`${CALENDAR}?visao=lista&data=2026-12-14`);

    const table = await screen.findByRole('table', { name: 'Posts' });
    const [, first, second] = within(table).getAllByRole('row');
    const row = within(first!);
    expect(row.getByText('Dica de saúde para o verão')).toBeInTheDocument();
    expect(row.getByText('+2')).toBeInTheDocument();
    expect(row.getByText('Imagem e mais 2 mídias')).toBeInTheDocument();
    expect(row.getByText('Agendado', { selector: 'span.rounded-full' })).toBeInTheDocument();
    expect(row.getByText('14/12/2026 18:05')).toBeInTheDocument();
    const targets = within(row.getByRole('list', { name: 'Contas de destino' }));
    expect(targets.getByText('Dra. Alfa')).toBeInTheDocument();
    expect(targets.getByText('Página Alfa')).toBeInTheDocument();
    expect(targets.getByText('· Falhou')).toBeInTheDocument();

    const other = within(second!);
    expect(other.getByText('Sem legenda')).toBeInTheDocument();
    expect(other.getByText('Vídeo')).toBeInTheDocument();
    expect(other.getByText('Publicado', { selector: 'span.rounded-full' })).toBeInTheDocument();

    expect(screen.getByText('Página 1 de 3 · 120 resultados')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Próxima/ }));
    expect(search(router)).toMatchObject({ pagina: '2' });
    await waitFor(() => expect(lastPostQuery(calls)?.get('page')).toBe('2'));
  });

  it('[CMP-NF3] a 375 px a Lista vira cartões com o mesmo conteúdo', async () => {
    screenWidth(375);
    setup();
    renderApp(`${CALENDAR}?visao=lista&data=2026-12-14`);

    const list = await screen.findByRole('list', { name: 'Posts' });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const cards = within(list)
      .getAllByRole('listitem')
      .filter((item) => item.parentElement === list);
    expect(cards).toHaveLength(2);
    const card = within(cards[0]!);
    expect(card.getByText('Dica de saúde para o verão')).toBeInTheDocument();
    expect(card.getByText('14/12/2026 18:05')).toBeInTheDocument();
    expect(card.getByText('+2')).toBeInTheDocument();
    expect(card.getByText('Dra. Alfa')).toBeInTheDocument();
    await expectNoAxeViolations();
  });

  it('[CMP-01.1] Dia mostra a grade do dia e navega para o anterior', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    renderApp(`${CALENDAR}?visao=dia&data=2026-12-14`);
    await screen.findByRole('grid', { name: 'Posts de Segunda-feira, 14/12/2026' });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    await waitFor(() => expect(lastCalendarQuery(calls)?.get('from')).toBe('2026-12-14'));
    expect(lastCalendarQuery(calls)?.get('to')).toBe('2026-12-14');
    expect(postCalls(calls)).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Período anterior' }));
    await screen.findByRole('heading', { name: 'Domingo, 13/12/2026' });
    await waitFor(() => expect(lastCalendarQuery(calls)?.get('from')).toBe('2026-12-13'));
  });
});

describe('calendário: estados', () => {
  it('[CMP-01.5] carregando mostra o esqueleto', async () => {
    setup({ posts: () => new Promise<Response>(() => {}) });
    renderApp(`${CALENDAR}?visao=lista&data=2026-12-14`);
    await screen.findByRole('heading', { name: 'Dezembro de 2026' });
    expect(screen.getByRole('status')).toHaveTextContent('Carregando…');
  });

  it('[CMP-01.5] período vazio diz que não há posts', async () => {
    setup({ posts: () => json({ items: [], page: 1, pageSize: 50, total: 0 }) });
    renderApp(`${CALENDAR}?visao=lista&data=2026-12-14`);
    expect(await screen.findByRole('heading', { name: 'Nenhum post neste período' })).toBeInTheDocument();
  });

  it('[CMP-03.5] vazio por causa dos filtros oferece "Limpar filtros"', async () => {
    const user = userEvent.setup();
    setup({ posts: () => json({ items: [], page: 1, pageSize: 50, total: 0 }) });
    const { router } = renderApp(`${CALENDAR}?visao=lista&data=2026-12-14&rede=TIKTOK`);
    const empty = (await screen.findByRole('heading', { name: 'Nenhum post encontrado' })).parentElement!;
    await user.click(within(empty).getByRole('button', { name: 'Limpar filtros' }));
    expect(search(router)).toEqual({ visao: 'lista', data: '2026-12-14' });
  });

  it('[CMP-01.5] erro mostra "Tentar de novo", que refaz a consulta', async () => {
    const user = userEvent.setup();
    let fail = true;
    setup({
      posts: () =>
        fail
          ? apiError(500, 'INTERNAL', 'Falhou')
          : json({ items: [scheduled], page: 1, pageSize: 50, total: 1 }),
    });
    renderApp(`${CALENDAR}?visao=lista&data=2026-12-14`);
    await screen.findByRole('heading', { name: 'Não deu para carregar' });
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByText('Dica de saúde para o verão')).toBeInTheDocument();
  });
});

describe('calendário: acessibilidade', () => {
  it('[CMP-NF2] axe sem violações na Lista e com o filtro aberto', async () => {
    const user = userEvent.setup();
    setup();
    renderApp(`${CALENDAR}?visao=lista&data=2026-12-14&status=FAILED`);
    await screen.findByRole('table', { name: 'Posts' });
    await expectNoAxeViolations();

    await user.click(screen.getByRole('button', { name: /^Contas/ }));
    await screen.findByRole('checkbox', { name: /Dra. Alfa/ });
    await expectNoAxeViolations();
  });

  it('[CMP-NF2] o item "Calendário" está na navegação da sub-conta', async () => {
    setup();
    renderApp(`${CALENDAR}?visao=lista&data=2026-12-14`);
    const menu = within(await screen.findByRole('complementary', { name: 'Menu principal' }));
    const link = await menu.findByRole('link', { name: 'Calendário' });
    expect(link).toHaveAttribute('href', CALENDAR);
    expect(link).toHaveAttribute('aria-current', 'page');
  });
});
