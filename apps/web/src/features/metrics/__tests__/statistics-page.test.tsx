import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import {
  KPIS,
  METRIC_STAGE_IMPORT_HINT,
  NATIVE_POSTS_METRICS_NOTE,
  type CategoryListResponse,
  type GoalsProgressResponse,
  type Kpi,
  type KpiValue,
  type LocationDto,
  type MetricsBreakdownResponse,
  type MetricsDailyResponse,
  type MetricsOverviewResponse,
  type MetricsPostItem,
  type MetricsPostsResponse,
  type Paginated,
  type SocialAccountDto,
  type TagListResponse,
} from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const base = `/locations/${LOCATION_A}`;
const PAGE = `/l/${LOCATION_A}/estatisticas`;
const ACCOUNT_IG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACCOUNT_FB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ACCOUNT_TT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ACCOUNT_YT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const CATEGORY_TIP = '11111111-1111-4111-8111-111111111111';
const CATEGORY_OLD = '22222222-2222-4222-8222-222222222222';
const TAG_CARDIO = '33333333-3333-4333-8333-333333333333';
const TAG_VERAO = '44444444-4444-4444-8444-444444444444';
const TAG_CAMPANHA = '55555555-5555-4555-8555-555555555555';

const categories: CategoryListResponse = {
  items: [
    { id: CATEGORY_TIP, name: 'Dica de saúde', color: 'GREEN', archived: false, postCount: 4 },
    { id: CATEGORY_OLD, name: 'Institucional', color: 'BLUE', archived: true, postCount: 1 },
  ],
};
const tags: TagListResponse = {
  items: [
    { id: TAG_CARDIO, name: 'cardiologia', postCount: 3 },
    { id: TAG_VERAO, name: 'verão', postCount: 2 },
    { id: TAG_CAMPANHA, name: 'campanha-dezembro', postCount: 1 },
  ],
};

const account = (id: string, platform: SocialAccountDto['platform'], name: string): SocialAccountDto => ({
  id,
  platform,
  type:
    platform === 'INSTAGRAM'
      ? 'INSTAGRAM_BUSINESS'
      : platform === 'FACEBOOK'
        ? 'FACEBOOK_PAGE'
        : platform === 'TIKTOK'
          ? 'TIKTOK_PROFILE'
          : 'YOUTUBE_CHANNEL',
  authProvider: platform === 'TIKTOK' ? 'TIKTOK' : platform === 'YOUTUBE' ? 'GOOGLE' : 'META_FACEBOOK',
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
  account(ACCOUNT_TT, 'TIKTOK', 'Alfa no TikTok'),
  account(ACCOUNT_YT, 'YOUTUBE', 'Canal Alfa'),
];

const kpi = (value: number | null, previous: number | null, deltaPct: number | null): KpiValue => ({
  value,
  previous,
  deltaPct,
});
const kpis = Object.fromEntries(KPIS.map((key) => [key, kpi(null, null, null)])) as Record<Kpi, KpiValue>;
Object.assign(kpis, {
  posts: kpi(2, 4, -50),
  reach: kpi(1500, 1200, 25),
  views: kpi(3000, 0, null),
  likes: kpi(90, 100, -10),
  comments: kpi(12, 10, 20),
  shares: kpi(6, 6, 0),
  saves: kpi(4, null, null),
  engagement: kpi(112, 120, -6.666),
  engagementRate: kpi(112 / 1500, 0.1, -25.33),
  followers: kpi(5230, 5200, 0.577),
  followerGrowth: kpi(30, 12, 150),
});

const overview: MetricsOverviewResponse = {
  range: { from: '2026-11-15', to: '2026-12-14', previousFrom: '2026-10-16', previousTo: '2026-11-14' },
  kpis,
  freshness: {
    oldestSuccessAt: '2026-12-14T14:45:00.000Z',
    accounts: [
      {
        accountId: ACCOUNT_IG,
        name: 'Dra. Alfa',
        platform: 'INSTAGRAM',
        lastSuccessAt: '2026-12-14T14:45:00.000Z',
        alert: null,
      },
      {
        accountId: ACCOUNT_FB,
        name: 'Página Alfa',
        platform: 'FACEBOOK',
        lastSuccessAt: null,
        alert: 'NEEDS_REAUTH',
      },
    ],
  },
};

const daily: MetricsDailyResponse = {
  days: [
    { date: '2026-12-13', posts: 0, engagement: 0, followers: null, accountReach: null, accountViews: null },
    { date: '2026-12-14', posts: 2, engagement: 112, followers: 5230, accountReach: 800, accountViews: 1200 },
  ],
};

const item = (overrides: Partial<MetricsPostItem>): MetricsPostItem => ({
  targetId: 't1',
  postId: 'p1',
  accountId: ACCOUNT_IG,
  platform: 'INSTAGRAM',
  format: 'PHOTO',
  publishedAt: '2026-12-14T12:00:00.000Z',
  captionExcerpt: 'Dica de saúde para o verão',
  thumbnail: { url: 'http://media.test/a.jpg', kind: 'IMAGE' },
  permalink: 'https://www.instagram.com/p/abc',
  stage: 'T1H',
  collectedAt: '2026-12-14T13:05:00.000Z',
  views: 3000,
  reach: 1500,
  likes: 90,
  comments: 12,
  shares: 6,
  saves: 4,
  engagement: 112,
  engagementRate: 112 / 1500,
  category: { id: CATEGORY_TIP, name: 'Dica de saúde', color: 'GREEN' },
  tags: [
    { id: TAG_CAMPANHA, name: 'campanha-dezembro' },
    { id: TAG_CARDIO, name: 'cardiologia' },
    { id: TAG_VERAO, name: 'verão' },
  ],
  origin: 'QUEUE',
  ...overrides,
});
const items = [
  item({}),
  item({
    targetId: 't2',
    postId: 'p2',
    accountId: ACCOUNT_FB,
    platform: 'FACEBOOK',
    captionExcerpt: 'Post novo no Facebook',
    category: null,
    tags: [{ id: TAG_CARDIO, name: 'cardiologia' }],
    origin: 'COMPOSER',
    permalink: null,
    stage: null,
    collectedAt: null,
    views: null,
    reach: null,
    likes: null,
    comments: null,
    shares: null,
    saves: null,
    engagement: null,
    engagementRate: null,
  }),
];
const postsResponse: MetricsPostsResponse = {
  items,
  total: 2,
  totals: {
    posts: 2,
    views: 3000,
    reach: 1500,
    likes: 90,
    comments: 12,
    shares: 6,
    saves: 4,
    engagement: 112,
    engagementRate: 112 / 1500,
  },
};

const breakdowns: Record<string, MetricsBreakdownResponse> = {
  CATEGORY: {
    dimension: 'CATEGORY',
    groups: [
      {
        key: CATEGORY_TIP,
        label: 'Dica de saúde',
        color: 'GREEN',
        totals: { ...postsResponse.totals, posts: 1 },
      },
      {
        key: null,
        label: 'Sem categoria',
        totals: { ...postsResponse.totals, posts: 1, engagement: 0, engagementRate: null },
      },
    ],
    total: postsResponse.totals,
    overlapping: false,
  },
  TAG: {
    dimension: 'TAG',
    groups: [
      { key: TAG_CARDIO, label: 'cardiologia', totals: { ...postsResponse.totals, posts: 2 } },
      { key: TAG_VERAO, label: 'verão', totals: { ...postsResponse.totals, posts: 1 } },
    ],
    total: postsResponse.totals,
    overlapping: true,
  },
  ORIGIN: {
    dimension: 'ORIGIN',
    groups: [
      { key: 'QUEUE', label: 'Fila', totals: { ...postsResponse.totals, posts: 1 } },
      {
        key: 'COMPOSER',
        label: 'Composer',
        totals: { ...postsResponse.totals, posts: 1, engagement: 0, engagementRate: 0 },
      },
    ],
    total: postsResponse.totals,
    overlapping: false,
  },
  FORMAT: {
    dimension: 'FORMAT',
    groups: [{ key: 'PHOTO', label: 'Foto', totals: postsResponse.totals }],
    total: postsResponse.totals,
    overlapping: false,
  },
};

function setup({
  socialAccounts = accounts,
  overviewHandler = (): Response => json(overview),
  postsHandler = (): Response => json(postsResponse),
  breakdownHandler = (req: MockRequest): Response => json(breakdowns[req.query.get('dimension') ?? '']),
}: {
  socialAccounts?: SocialAccountDto[];
  overviewHandler?: (req: MockRequest) => Response;
  postsHandler?: (req: MockRequest) => Response;
  breakdownHandler?: (req: MockRequest) => Response;
} = {}) {
  const loc = location(LOCATION_A, 'Clínica Alfa');
  return mockApi({
    [`GET ${base}`]: () => json(loc),
    'GET /locations': () =>
      json({ items: [loc], page: 1, pageSize: 50, total: 1 } satisfies Paginated<LocationDto>),
    [`GET ${base}/social-accounts`]: () => json(socialAccounts),
    [`GET ${base}/integration-status`]: () =>
      json({ counts: { ACTIVE: 3, NEEDS_REAUTH: 0, DISCONNECTED: 0 }, actionRequired: [] }),
    [`GET ${base}/metrics/overview`]: overviewHandler,
    [`GET ${base}/metrics/daily`]: () => json(daily),
    [`GET ${base}/metrics/posts`]: postsHandler,
    [`GET ${base}/metrics/breakdown`]: breakdownHandler,
    [`GET ${base}/categories`]: () => json(categories),
    [`GET ${base}/tags`]: () => json(tags),
    // Cartão "Metas do mês" (MTA-02.2), testado em features/goals.
    [`GET ${base}/goals/progress`]: (req) =>
      json({
        month: req.query.get('month') ?? '2026-12',
        closed: false,
        dayOfMonth: 14,
        daysInMonth: 31,
        goals: [],
        freshness: overview.freshness,
      } satisfies GoalsProgressResponse),
  });
}

const callsTo = (calls: MockRequest[], route: string) =>
  calls.filter((call) => call.path === `${base}/metrics/${route}`);
const lastQuery = (calls: MockRequest[], route: string) =>
  Object.fromEntries(callsTo(calls, route).at(-1)?.query ?? new URLSearchParams());
const search = (router: ReturnType<typeof renderApp>['router']) =>
  Object.fromEntries(new URLSearchParams(router.state.location.search));
const kpiValue = (key: Kpi) => screen.getByTestId(`kpi-${key}-value`).textContent;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
  signIn('OWNER');
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Estatísticas: filtros na URL', () => {
  it('[MET-04.1] abre nos últimos 30 dias e consulta as três rotas com o mesmo filtro', async () => {
    const { calls } = setup();
    renderApp(PAGE);

    await screen.findByTestId('kpi-reach-value');
    expect(screen.getByRole('button', { name: '30 dias' })).toHaveAttribute('aria-pressed', 'true');
    expect(lastQuery(calls, 'overview')).toEqual({ from: '2026-11-15', to: '2026-12-14' });
    expect(lastQuery(calls, 'daily')).toEqual({ from: '2026-11-15', to: '2026-12-14' });
    await waitFor(() => expect(callsTo(calls, 'posts')).toHaveLength(2));
  });

  it('[MET-04.1] abrir a URL aplica período, contas e redes; mudar escreve na URL', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    const { router } = renderApp(`${PAGE}?de=2026-12-01&ate=2026-12-07&contas=${ACCOUNT_IG}&redes=INSTAGRAM`);

    await screen.findByTestId('kpi-reach-value');
    expect(lastQuery(calls, 'overview')).toEqual({
      from: '2026-12-01',
      to: '2026-12-07',
      accountIds: ACCOUNT_IG,
      platforms: 'INSTAGRAM',
    });
    expect(screen.getByRole('button', { name: 'Contas: 1 selecionado' })).toBeInTheDocument();
    expect(
      within(screen.getByRole('group', { name: 'Redes' })).getByRole('button', { name: /Instagram/ }),
    ).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: '7 dias' }));
    expect(search(router)).toMatchObject({ de: '2026-12-08', ate: '2026-12-14' });

    await user.click(
      within(screen.getByRole('group', { name: 'Redes' })).getByRole('button', { name: /Facebook/ }),
    );
    expect(search(router).redes).toBe('INSTAGRAM,FACEBOOK');
    await waitFor(() => expect(lastQuery(calls, 'overview').platforms).toBe('INSTAGRAM,FACEBOOK'));
  });

  it('[COL-04.2] o filtro "Em colaboração" vai para a URL e para as consultas; o selo aparece na tabela', async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      postsHandler: () =>
        json({ ...postsResponse, items: [item({ collaborators: ['dra.beta'] }), items[1]] }),
    });
    const { router } = renderApp(`${PAGE}?de=2026-12-01&ate=2026-12-07&colab=sim`);

    await screen.findByTestId('kpi-reach-value');
    expect(screen.getByRole('combobox', { name: 'Em colaboração' })).toHaveValue('yes');
    expect(lastQuery(calls, 'overview')).toEqual({ from: '2026-12-01', to: '2026-12-07', collab: 'yes' });
    expect(
      (await screen.findAllByRole('img', { name: 'Em colaboração com @dra.beta' })).length,
    ).toBeGreaterThan(0);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Em colaboração' }), 'no');
    expect(search(router).colab).toBe('nao');
    await waitFor(() => expect(lastQuery(calls, 'posts').collab).toBe('no'));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Em colaboração' }), '');
    expect(search(router).colab).toBeUndefined();
  });

  it('[MTY-03.1] o filtro de contas lista as quatro redes com métricas', async () => {
    const user = userEvent.setup();
    setup();
    renderApp(PAGE);
    await user.click(await screen.findByRole('button', { name: 'Contas' }));
    const popover = screen.getByRole('dialog', { name: 'Filtrar por contas' });
    expect(within(popover).getByText('Dra. Alfa')).toBeInTheDocument();
    expect(within(popover).getByText('Página Alfa')).toBeInTheDocument();
    expect(within(popover).getByText('Alfa no TikTok')).toBeInTheDocument();
    expect(within(popover).getByText('Canal Alfa')).toBeInTheDocument();
  });

  it('[MTY-03.1] o filtro de redes traz Instagram, Facebook, TikTok e YouTube e escreve na URL', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    const { router } = renderApp(PAGE);
    await screen.findByTestId('kpi-reach-value');
    const group = screen.getByRole('group', { name: 'Redes' });
    expect(
      within(group)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Instagram', 'Facebook', 'TikTok', 'YouTube']);

    await user.click(within(group).getByRole('button', { name: 'TikTok' }));
    await user.click(within(group).getByRole('button', { name: 'YouTube' }));
    expect(search(router).redes).toBe('TIKTOK,YOUTUBE');
    await waitFor(() => expect(lastQuery(calls, 'overview').platforms).toBe('TIKTOK,YOUTUBE'));
    expect(within(group).getByRole('button', { name: 'YouTube' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('[MET-04.1] período personalizado acima de 93 dias não é aplicado', async () => {
    const user = userEvent.setup();
    setup();
    const { router } = renderApp(PAGE);
    await user.click(await screen.findByRole('button', { name: /Personalizado/ }));
    const popover = screen.getByRole('dialog', { name: 'Período personalizado' });
    const [from, to] = within(popover).getAllByDisplayValue(/2026-/);
    await user.clear(from!);
    await user.type(from!, '2026-08-01');
    expect(within(popover).getByText('O período pode ter no máximo 93 dias.')).toBeInTheDocument();
    expect(within(popover).getByRole('button', { name: 'Aplicar' })).toBeDisabled();

    await user.clear(from!);
    await user.type(from!, '2026-10-01');
    await user.clear(to!);
    await user.type(to!, '2026-10-31');
    await user.click(within(popover).getByRole('button', { name: 'Aplicar' }));
    expect(search(router)).toMatchObject({ de: '2026-10-01', ate: '2026-10-31' });
  });
});

describe('Estatísticas: KPIs e frescor', () => {
  it('[MET-04.2] [MET-04.3] mostra os 10 KPIs, a variação e "—" sem base', async () => {
    setup();
    renderApp(PAGE);
    await screen.findByTestId('kpi-reach-value');

    expect(
      screen.getAllByRole('listitem').filter((li) => li.dataset.testid?.startsWith('kpi-')),
    ).toHaveLength(10);
    expect(kpiValue('reach')).toBe('1.500');
    expect(kpiValue('engagementRate')).toBe('7,5%');
    expect(within(screen.getByTestId('kpi-reach')).getByText('+25,0%')).toHaveClass('text-success');
    expect(within(screen.getByTestId('kpi-likes')).getByText('−10,0%')).toHaveClass('text-destructive');
    expect(within(screen.getByTestId('kpi-views')).getByText('—')).toBeInTheDocument();
    expect(within(screen.getByTestId('kpi-followers')).getByText('+30 no período')).toBeInTheDocument();
  });

  it('[MET-04.2] o tooltip mostra a fórmula do KPI', async () => {
    const user = userEvent.setup();
    setup();
    renderApp(PAGE);
    await user.click(await screen.findByRole('button', { name: 'Como é calculado: Engajamento' }));
    expect(
      await screen.findByText('Curtidas + comentários + compartilhamentos + salvamentos'),
    ).toBeInTheDocument();
  });

  it('[MET-03.1] [MET-03.2] mostra "Atualizado há X min" e o alerta com link para Contas', async () => {
    setup();
    renderApp(PAGE);
    expect(await screen.findByTestId('metrics-updated')).toHaveTextContent('Atualizado há 15 min');
    const alerts = screen.getByRole('region', { name: 'Alertas de atualização' });
    expect(within(alerts).getByText('Página Alfa (Facebook):')).toBeInTheDocument();
    expect(within(alerts).getByText('Reconecte a conta para voltar a coletar')).toBeInTheDocument();
    expect(within(alerts).getByRole('link', { name: 'Ir para Contas' })).toHaveAttribute(
      'href',
      `/l/${LOCATION_A}/contas`,
    );
    expect(within(alerts).queryByText(/Dra\. Alfa/)).not.toBeInTheDocument();
  });

  it('[MET-03.2] alerta de limite não oferece reconectar', async () => {
    setup({
      overviewHandler: () =>
        json({
          ...overview,
          freshness: {
            ...overview.freshness,
            accounts: [{ ...overview.freshness.accounts[0]!, alert: 'RATE_LIMITED' }],
          },
        }),
    });
    renderApp(PAGE);
    const alerts = await screen.findByRole('region', { name: 'Alertas de atualização' });
    expect(
      within(alerts).getByText('A rede está limitando as consultas; nova tentativa em breve'),
    ).toBeInTheDocument();
    expect(within(alerts).queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('Estatísticas: série, Top 5 e tabela', () => {
  it('[MET-05.1] [MET-05.2] a tabela da série mostra zero sem publicação e "—" sem foto', async () => {
    setup();
    renderApp(PAGE);
    const table = await screen.findByRole('table', { name: 'Série diária' });
    const [, empty, full] = within(table).getAllByRole('row');
    expect(
      within(empty!)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['13/12/2026', '0', '0', '—', '—', '—']);
    expect(
      within(full!)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['14/12/2026', '2', '112', '5.230', '800', '1.200']);
  });

  it('[MTY-02.1] visualizações diárias da conta no seletor da linha e na tabela, com lacuna sem valor', async () => {
    const user = userEvent.setup();
    setup();
    renderApp(PAGE);
    const table = await screen.findByRole('table', { name: 'Série diária' });
    expect(within(table).getByRole('columnheader', { name: 'Visualizações da conta' })).toBeInTheDocument();
    const [, empty, full] = within(table).getAllByRole('row');
    expect(within(empty!).getAllByRole('cell').at(-1)!.textContent).toBe('—');
    expect(within(full!).getAllByRole('cell').at(-1)!.textContent).toBe('1.200');
    const group = screen.getByRole('group', { name: 'Métrica da linha' });
    const option = within(group).getByRole('button', { name: 'Visualizações da conta' });
    expect(option).toHaveAttribute('aria-pressed', 'false');
    await user.click(option);
    expect(option).toHaveAttribute('aria-pressed', 'true');
    expect(
      within(screen.getByRole('region', { name: 'Contas por dia' })).getByRole('heading', {
        name: 'Visualizações da conta',
      }),
    ).toBeInTheDocument();
  });

  it('[MET-06.3] Top 5 consulta por engajamento e mostra engajamento e taxa', async () => {
    const { calls } = setup();
    renderApp(PAGE);
    const top = await screen.findByRole('region', { name: 'Top 5 por engajamento' });
    expect(within(top).getByText('Dica de saúde para o verão')).toBeInTheDocument();
    expect(within(top).getByText('7,5%')).toBeInTheDocument();
    expect(callsTo(calls, 'posts').map((call) => Object.fromEntries(call.query))).toContainEqual({
      from: '2026-11-15',
      to: '2026-12-14',
      sort: 'engagement',
      order: 'desc',
      page: '1',
      pageSize: '5',
    });
  });

  it('[MET-06.1] [MET-03.3] linhas com métricas, "—", marco da coleta e link na rede', async () => {
    setup();
    renderApp(PAGE);
    const table = await screen.findByRole('table', { name: 'Posts publicados no período' });
    const [, first, second] = within(table).getAllByRole('row');
    expect(within(first!).getByText('Dra. Alfa')).toBeInTheDocument();
    expect(within(first!).getByText('1h')).toBeInTheDocument();
    expect(first).toHaveTextContent('14/12/2026 10:05');
    expect(within(first!).getByRole('link', { name: /Ver na rede/ })).toHaveAttribute(
      'href',
      'https://www.instagram.com/p/abc',
    );
    expect(within(second!).getByText('Aguardando primeira coleta')).toBeInTheDocument();
    expect(within(second!).getAllByText('—')).toHaveLength(8);
  });

  it('[MTY-01.4] destino encerrado sem coleta mostra "Sem métricas na rede"', async () => {
    setup({
      postsHandler: () =>
        json({
          ...postsResponse,
          items: [
            item({
              targetId: 't3',
              postId: 'p3',
              accountId: ACCOUNT_TT,
              platform: 'TIKTOK',
              format: 'VIDEO',
              captionExcerpt: 'Vídeo privado no TikTok',
              permalink: null,
              stage: null,
              done: true,
              collectedAt: null,
              views: null,
              reach: null,
              likes: null,
              comments: null,
              shares: null,
              saves: null,
              engagement: null,
              engagementRate: null,
            }),
          ],
          total: 1,
        }),
    });
    renderApp(PAGE);
    const table = await screen.findByRole('table', { name: 'Posts publicados no período' });
    const [, row] = within(table).getAllByRole('row');
    expect(within(row!).getByText('Sem métricas na rede')).toBeInTheDocument();
    expect(within(row!).queryByText('Aguardando primeira coleta')).not.toBeInTheDocument();
    expect(within(row!).getByText('Alfa no TikTok')).toBeInTheDocument();
  });

  it('[MTY-03.1] o alcance diário da conta é rotulado pelo dia da rede', async () => {
    setup();
    renderApp(PAGE);
    await screen.findByRole('table', { name: 'Série diária' });
    expect(
      screen.getByText('Alcance e visualizações da conta: Dia da rede (horário do Pacífico).'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Dia da Meta/)).not.toBeInTheDocument();
  });

  it('[MTY-03.2] o tooltip da taxa explica a base de alcance ou visualizações', async () => {
    const user = userEvent.setup();
    setup();
    renderApp(PAGE);
    await user.click(await screen.findByRole('button', { name: 'Como é calculado: Taxa de engajamento' }));
    expect(
      await screen.findByText(
        'Engajamento ÷ alcance (ou ÷ visualizações, nas redes que não informam alcance)',
      ),
    ).toBeInTheDocument();
  });

  it('[MET-07.1] a linha de total bate com os KPIs', async () => {
    setup();
    renderApp(PAGE);
    await screen.findByTestId('metrics-total-row');
    expect(screen.getByTestId('metrics-total-row')).toHaveTextContent('Total · 2 publicações');
    for (const key of [
      'reach',
      'views',
      'likes',
      'comments',
      'shares',
      'saves',
      'engagement',
      'engagementRate',
    ] as const)
      expect(screen.getByTestId(`total-${key}`).textContent).toBe(kpiValue(key));
  });

  it('[MET-06.2] clicar no cabeçalho ordena (e inverte no segundo clique) pela URL', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    const { router } = renderApp(PAGE);
    const table = await screen.findByRole('table', { name: 'Posts publicados no período' });

    await user.click(within(table).getByRole('button', { name: 'Alcance' }));
    expect(search(router)).toMatchObject({ ordem: 'reach' });
    expect(within(table).getByRole('columnheader', { name: 'Alcance' })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
    await waitFor(() =>
      expect(lastQuery(calls, 'posts')).toMatchObject({ sort: 'reach', order: 'desc', pageSize: '25' }),
    );

    await user.click(within(table).getByRole('button', { name: 'Alcance' }));
    expect(search(router)).toMatchObject({ ordem: 'reach', dir: 'asc' });
  });
});

describe('Estatísticas: categoria, tag e origem', () => {
  it('[CAT-05.1] os filtros vêm da URL e vão para todas as consultas de métricas', async () => {
    const { calls } = setup();
    renderApp(
      `${PAGE}?de=2026-12-01&ate=2026-12-07&categorias=${CATEGORY_TIP},NONE&tags=${TAG_CARDIO}&origens=QUEUE`,
    );
    await screen.findByTestId('kpi-reach-value');
    await waitFor(() => expect(callsTo(calls, 'breakdown')).not.toHaveLength(0));
    const expected = {
      from: '2026-12-01',
      to: '2026-12-07',
      categoryIds: `${CATEGORY_TIP},NONE`,
      tagIds: TAG_CARDIO,
      origins: 'QUEUE',
    };
    expect(lastQuery(calls, 'overview')).toEqual(expected);
    expect(lastQuery(calls, 'daily')).toEqual(expected);
    expect(lastQuery(calls, 'breakdown')).toEqual({ ...expected, dimension: 'CATEGORY' });
    await waitFor(() => expect(callsTo(calls, 'posts')).toHaveLength(2));
    for (const call of callsTo(calls, 'posts'))
      expect(Object.fromEntries(call.query)).toMatchObject(expected);
    expect(screen.getByRole('button', { name: 'Categoria: 2 selecionados' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tags: 1 selecionado' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Origem: 1 selecionado' })).toBeInTheDocument();
  });

  it('[CAT-06.2] categoria ou tag apagada na URL sai dela antes de consultar as métricas', async () => {
    const GONE_CAT = '66666666-6666-4666-8666-666666666666';
    const GONE_TAG = '77777777-7777-4777-8777-777777777777';
    const { calls } = setup();
    const { router } = renderApp(
      `${PAGE}?de=2026-12-01&ate=2026-12-07&categorias=${GONE_CAT},${CATEGORY_OLD}&tags=${GONE_TAG}`,
    );
    await screen.findByTestId('kpi-reach-value');

    await waitFor(() => expect(search(router).categorias).toBe(CATEGORY_OLD));
    expect(search(router).tags).toBeUndefined();
    await waitFor(() => expect(callsTo(calls, 'breakdown')).not.toHaveLength(0));
    for (const route of ['overview', 'daily', 'posts', 'breakdown']) {
      for (const call of callsTo(calls, route)) {
        expect(call.query.get('categoryIds')).toBe(CATEGORY_OLD);
        expect(call.query.get('tagIds')).toBeNull();
      }
    }
    expect(screen.getByRole('button', { name: 'Categoria: 1 selecionado' })).toBeInTheDocument();
  });

  it('[CAT-05.1] as listas dos filtros usam o mesmo cache da tela "Categorias e tags"', async () => {
    const { calls } = setup();
    const { client } = renderApp(PAGE);
    await screen.findByTestId('kpi-reach-value');

    expect(client.getQueryData(['labels', LOCATION_A, 'categories'])).toEqual(categories);
    expect(client.getQueryData(['labels', LOCATION_A, 'tags'])).toEqual(tags);
    expect(calls.filter((call) => call.path === `${base}/categories`)).toHaveLength(1);
  });

  it('[CAT-05.1] escolher categoria, tag e origem escreve na URL e refaz as consultas', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    const { router } = renderApp(PAGE);
    await screen.findByTestId('kpi-reach-value');

    await user.click(screen.getByRole('button', { name: 'Categoria' }));
    const categoryPopover = screen.getByRole('dialog', { name: 'Filtrar por categoria' });
    expect(within(categoryPopover).getByText('Arquivada')).toBeInTheDocument();
    await user.click(within(categoryPopover).getByRole('checkbox', { name: /Sem categoria/ }));
    await user.click(within(categoryPopover).getByRole('checkbox', { name: /Institucional/ }));
    expect(search(router).categorias).toBe(`NONE,${CATEGORY_OLD}`);
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'Tags' }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'Filtrar por tags' })).getByRole('checkbox', {
        name: 'verão',
      }),
    );
    expect(search(router).tags).toBe(TAG_VERAO);
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'Origem' }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'Filtrar por origem' })).getByRole('checkbox', {
        name: 'Importação CSV',
      }),
    );
    expect(search(router).origens).toBe('CSV');
    await waitFor(() =>
      expect(lastQuery(calls, 'overview')).toMatchObject({
        categoryIds: `NONE,${CATEGORY_OLD}`,
        tagIds: TAG_VERAO,
        origins: 'CSV',
      }),
    );
    await waitFor(() => expect(lastQuery(calls, 'breakdown')).toMatchObject({ origins: 'CSV' }));
  });

  it('[CAT-05.1] a tabela de posts mostra categoria, tags (até 2 e "+N") e origem', async () => {
    setup();
    renderApp(PAGE);
    const table = await screen.findByRole('table', { name: 'Posts publicados no período' });
    expect(within(table).getByRole('columnheader', { name: 'Categoria' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Tags' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Origem' })).toBeInTheDocument();
    const [, first, second] = within(table).getAllByRole('row');
    expect(within(first!).getByText('Dica de saúde')).toBeInTheDocument();
    expect(within(first!).getByText('campanha-dezembro')).toBeInTheDocument();
    expect(within(first!).getByText('cardiologia')).toBeInTheDocument();
    expect(within(first!).queryByText('verão')).not.toBeInTheDocument();
    expect(first).toHaveTextContent('+1: verão');
    expect(within(first!).getByText('Fila')).toBeInTheDocument();
    expect(within(second!).getByText('Sem categoria')).toBeInTheDocument();
    expect(within(second!).getByText('Composer')).toBeInTheDocument();
  });

  it('[CAT-05.2] [CAT-05.3] "Desempenho por" Categoria: grupos com posts, engajamento e taxa; total igual aos KPIs', async () => {
    setup();
    renderApp(PAGE);
    const section = await screen.findByRole('region', { name: 'Desempenho por' });
    expect(within(section).getByRole('tab', { name: 'Categoria' })).toHaveAttribute('aria-selected', 'true');
    expect(
      within(section)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['Categoria', 'Tag', 'Origem', 'Formato']);
    const table = await within(section).findByRole('table', { name: 'Desempenho por categoria' });
    const rows = within(table).getAllByRole('row');
    expect(
      within(rows[1]!)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['1', '112', '7,5%']);
    expect(within(rows[1]!).getByRole('rowheader')).toHaveTextContent('Dica de saúde');
    expect(within(rows[2]!).getByRole('rowheader')).toHaveTextContent('Sem categoria');
    expect(within(rows[2]!).getAllByRole('cell').at(-1)!.textContent).toBe('—');
    const total = within(section).getByTestId('breakdown-total-row');
    expect(total).toHaveTextContent('Total');
    expect(within(total).getAllByRole('cell')[2]!.textContent).toBe(kpiValue('engagementRate'));
    expect(within(section).queryByTestId('breakdown-overlap-note')).not.toBeInTheDocument();
  });

  it('[CAT-05.3] aba Tag avisa que um post conta em cada tag', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    renderApp(PAGE);
    const section = await screen.findByRole('region', { name: 'Desempenho por' });
    await user.click(within(section).getByRole('tab', { name: 'Tag' }));
    expect(await within(section).findByTestId('breakdown-overlap-note')).toHaveTextContent(
      'Um post com várias tags conta em cada uma.',
    );
    expect(within(section).getByRole('table', { name: 'Desempenho por tag' })).toBeInTheDocument();
    expect(within(section).getByTestId('breakdown-total-row')).toHaveTextContent('Total (cada post uma vez)');
    expect(lastQuery(calls, 'breakdown').dimension).toBe('TAG');
  });

  it('[CAT-05.2] abas Origem e Formato consultam a dimensão e mostram os rótulos', async () => {
    const user = userEvent.setup();
    setup();
    renderApp(PAGE);
    const section = await screen.findByRole('region', { name: 'Desempenho por' });
    await user.click(within(section).getByRole('tab', { name: 'Origem' }));
    const origin = await within(section).findByRole('table', { name: 'Desempenho por origem' });
    expect(within(origin).getByRole('rowheader', { name: 'Fila' })).toBeInTheDocument();
    await user.click(within(section).getByRole('tab', { name: 'Formato' }));
    const format = await within(section).findByRole('table', { name: 'Desempenho por formato' });
    expect(within(format).getByRole('rowheader', { name: 'Foto' })).toBeInTheDocument();
  });

  it('[CAT-05.2] "Desempenho por" sem publicações mostra o vazio', async () => {
    setup({
      breakdownHandler: () =>
        json({
          dimension: 'CATEGORY',
          groups: [],
          total: { ...postsResponse.totals, posts: 0 },
          overlapping: false,
        }),
    });
    renderApp(PAGE);
    const section = await screen.findByRole('region', { name: 'Desempenho por' });
    expect(
      await within(section).findByRole('heading', { name: 'Nenhuma publicação no período' }),
    ).toBeInTheDocument();
  });

  it('[CAT-05.2] erro do "Desempenho por" oferece "Tentar de novo" sem derrubar a página', async () => {
    setup({ breakdownHandler: () => apiError(500, 'INTERNAL', 'Falhou') });
    renderApp(PAGE);
    const section = await screen.findByRole('region', { name: 'Desempenho por' });
    expect(await within(section).findByRole('alert')).toHaveTextContent('Não deu para carregar');
    expect(within(section).getByRole('button', { name: 'Tentar de novo' })).toBeInTheDocument();
    expect(screen.getByTestId('kpi-reach-value')).toBeInTheDocument();
  });
});

describe('Estatísticas: estados', () => {
  it('sem contas conectadas, convida a conectar e não consulta métricas', async () => {
    const { calls } = setup({ socialAccounts: [] });
    renderApp(PAGE);
    expect(
      await screen.findByRole('heading', { name: 'Conecte uma rede social para ver estatísticas' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ir para Contas' })).toHaveAttribute(
      'href',
      `/l/${LOCATION_A}/contas`,
    );
    expect(calls.some((call) => call.path.includes('/metrics/'))).toBe(false);
  });

  it('sem posts no período, mostra o vazio da tabela', async () => {
    setup({
      postsHandler: () => json({ items: [], total: 0, totals: { ...postsResponse.totals, posts: 0 } }),
    });
    renderApp(PAGE);
    expect(await screen.findByRole('heading', { name: 'Nenhuma publicação no período' })).toBeInTheDocument();
  });

  it('erro da API mostra "Tentar de novo"', async () => {
    setup({ overviewHandler: () => apiError(500, 'INTERNAL', 'Falhou') });
    renderApp(PAGE);
    expect(await screen.findByRole('alert')).toHaveTextContent('Não deu para carregar');
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeInTheDocument();
  });

  it('o item "Estatísticas" está no menu da sub-conta', async () => {
    setup();
    renderApp(PAGE);
    const menu = await screen.findByRole('complementary', { name: 'Menu principal' });
    expect(await within(menu).findByRole('link', { name: 'Estatísticas' })).toHaveAttribute('href', PAGE);
  });

  it('sem violações de acessibilidade', async () => {
    setup();
    renderApp(PAGE);
    await screen.findByTestId('metrics-total-row');
    const { violations } = await axe(document.body, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html.slice(0, 120)) }))).toEqual(
      [],
    );
  });
});

describe('Estatísticas: posts publicados na rede (spec 15)', () => {
  const native = item({
    targetId: 't9',
    postId: 'p9',
    captionExcerpt: 'Post antigo do perfil',
    origin: 'NATIVE',
    stage: 'IMPORT',
    collectedAt: '2026-12-10T13:05:00.000Z',
  });
  const withNative = (): Response =>
    json({ ...postsResponse, items: [...items, native], total: 3 } satisfies MetricsPostsResponse);

  it('[HIS-03.3] o marco IMPORT aparece como "Na importação" com o dia e a dica', async () => {
    setup({ postsHandler: withNative });
    renderApp(PAGE);
    const table = await screen.findByRole('table', { name: 'Posts publicados no período' });
    const row = within(table).getByText('Post antigo do perfil').closest('tr') as HTMLElement;

    expect(within(row).getByText('Na importação')).toBeInTheDocument();
    expect(row).toHaveTextContent('10/12/2026');
    expect(row).toHaveTextContent(METRIC_STAGE_IMPORT_HINT);
    expect(row).toHaveTextContent('Publicado na rede');
    // Post nativo não é reaproveitado para agendar (HIS-02.7); o link na rede continua.
    expect(within(row).queryByRole('button', { name: /Reaproveitar na fila/ })).not.toBeInTheDocument();
    expect(within(row).getByRole('link', { name: /Ver na rede/ })).toBeInTheDocument();
  });

  it('[HIS-03.3] a nota dos posts importados aparece só com posts nativos no período', async () => {
    setup({ postsHandler: withNative });
    renderApp(PAGE);
    expect(await screen.findByText(`${NATIVE_POSTS_METRICS_NOTE}.`)).toBeInTheDocument();
  });

  it('[HIS-03.3] sem posts nativos, nenhuma nota', async () => {
    setup();
    renderApp(PAGE);
    await screen.findByRole('table', { name: 'Posts publicados no período' });
    expect(screen.queryByText(`${NATIVE_POSTS_METRICS_NOTE}.`)).not.toBeInTheDocument();
  });

  it('[HIS-02.6] o filtro Origem oferece "Publicado na rede"', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    const { router } = renderApp(PAGE);
    await screen.findByTestId('kpi-reach-value');

    await user.click(screen.getByRole('button', { name: 'Origem' }));
    await user.click(screen.getByRole('checkbox', { name: /Publicado na rede/ }));

    expect(search(router).origens).toBe('NATIVE');
    await waitFor(() => expect(lastQuery(calls, 'posts').origins).toBe('NATIVE'));
  });
});
