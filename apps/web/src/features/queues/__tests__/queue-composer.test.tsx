import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import type {
  CalendarItem,
  LocationRole,
  MetricsPostItem,
  PostDetail,
  PostSummary,
  PostTargetView,
  QueueItemSummary,
  QueueSummary,
  SocialAccountDto,
} from '@crmsociais/shared';
import { LocationProvider, LocationRoute } from '@/features/location/location-context';
import { TopPosts } from '@/features/metrics/top-posts';
import { ListView } from '@/features/posts/calendar/list-view';
import { PostCard } from '@/features/posts/calendar/post-card';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const toastSuccess = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: toastSuccess } }));

const base = `/locations/${LOCATION_A}`;
const POST_ID = '77777777-7777-4777-8777-777777777777';
const QUEUE_A = '5a5a5a5a-5a5a-45a5-85a5-5a5a5a5a5a5a';
const QUEUE_B = '5b5b5b5b-5b5b-45b5-85b5-5b5b5b5b5b5b';
const ITEM_ID = '6c6c6c6c-6c6c-46c6-86c6-6c6c6c6c6c6c';
const TEMPLATE_ID = '6d6d6d6d-6d6d-46d6-86d6-6d6d6d6d6d6d';

const fb: SocialAccountDto = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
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

const target = (over: Partial<PostTargetView> = {}): PostTargetView => ({
  id: 'bbbbbbbb-0000-4000-8000-000000000000',
  accountId: fb.id,
  platform: 'FACEBOOK',
  accountName: fb.name,
  format: 'TEXT',
  captionOverride: null,
  options: {},
  status: 'DRAFT',
  runAt: null,
  holdReason: null,
  failureReason: null,
  failureMessage: null,
  attempts: 0,
  publishedAt: null,
  permalink: null,
  firstCommentOverride: null,
  comment: null,
  ...over,
});

const post = (over: Partial<PostDetail> = {}): PostDetail => ({
  id: POST_ID,
  status: 'DRAFT',
  scheduledAt: null,
  plannedAt: null,
  thumbnailAssetId: null,
  thumbnail: null,
  mediaCount: 0,
  createdBy: { id: 'u1', name: 'Ana Souza' },
  updatedAt: '2026-12-10T12:00:00.000Z',
  seriesId: null,
  queueId: null,
  series: null,
  queue: null,
  approvalMode: 'NONE',
  approvalStatus: 'NONE',
  version: 2,
  caption: 'Dica de saúde da semana',
  firstComment: null,
  mediaAssetIds: [],
  targets: [target()],
  ...over,
});

const queue = (over: Partial<QueueSummary> = {}): QueueSummary => ({
  id: QUEUE_A,
  name: 'Dicas de saúde',
  slots: [
    { weekday: 1, time: '09:00' },
    { weekday: 3, time: '09:00' },
  ],
  recycle: true,
  minRepeatDays: 30,
  prioritizeNew: true,
  itemCount: 4,
  nextAt: null,
  state: 'ACTIVE',
  pausedAt: null,
  createdAt: '2026-12-01T12:00:00.000Z',
  updatedAt: '2026-12-01T12:00:00.000Z',
  ...over,
});

const itemSummary: QueueItemSummary = {
  id: ITEM_ID,
  position: 4,
  captionPreview: 'Dica de saúde da semana',
  thumbnail: null,
  platforms: ['FACEBOOK'],
  useCount: 0,
  lastUsedAt: null,
  exhausted: false,
  createdAt: '2026-12-16T12:00:00.000Z',
  updatedAt: '2026-12-16T12:00:00.000Z',
};

type Handlers = Record<string, (req: MockRequest) => Response | Promise<Response>>;

function handlers({
  role = 'MANAGER',
  detail = post(),
  queues = [queue()],
  extra = {},
}: {
  role?: LocationRole;
  detail?: PostDetail;
  queues?: QueueSummary[];
  extra?: Handlers;
} = {}): Handlers {
  return {
    [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', role)),
    [`GET ${base}/social-accounts`]: () => json([fb]),
    [`GET ${base}/integration-status`]: () =>
      json({ counts: { ACTIVE: 1, NEEDS_REAUTH: 0, DISCONNECTED: 0 }, actionRequired: [] }),
    [`GET ${base}/posts/${POST_ID}`]: () => json(detail),
    [`GET ${base}/queues`]: () => json({ items: queues }),
    ...extra,
  };
}

const addCalls = (calls: MockRequest[]) =>
  calls.filter((call) => call.method === 'POST' && call.path.endsWith('/items'));

beforeEach(() => {
  toastSuccess.mockReset();
  signIn('MEMBER');
});

describe('"Adicionar à fila" no composer', () => {
  it('[FIL-02.1] com ?fila= o botão principal vira "Adicionar à fila": salva o rascunho, cria o item com removeSource e vai para a fila', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers({
        extra: {
          [`POST ${base}/posts`]: () => json(post({ version: 1 }), 201),
          [`POST ${base}/queues/${QUEUE_A}/items`]: () => json(itemSummary, 201),
        },
      }),
    );
    const { router } = renderApp(`/l/${LOCATION_A}/posts/novo?fila=${QUEUE_A}&conta=${fb.id}`);

    await user.type(await screen.findByRole('textbox', { name: 'Legenda' }), 'Dica de saúde da semana');
    expect(screen.queryByRole('button', { name: /Agendar|Publicar agora/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Salvar rascunho' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Adicionar à fila' }));
    // Salvou o rascunho e abriu a escolha com a fila da URL já marcada.
    await screen.findByRole('dialog', { name: 'Adicionar à fila' });
    expect(calls.some((call) => call.method === 'POST' && call.path === `${base}/posts`)).toBe(true);
    expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/posts/${POST_ID}`);
    // O composer recomeça do post salvo: a busca do diálogo é feita de novo a cada passo.
    const dialog = () => screen.getByRole('dialog', { name: 'Adicionar à fila' });
    expect(await screen.findByRole('radio', { name: /Dicas de saúde/ })).toBeChecked();
    expect(within(dialog()).getByText('2 publicações por semana · 4 itens')).toBeInTheDocument();

    await user.click(within(dialog()).getByRole('button', { name: 'Adicionar à fila' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/filas/${QUEUE_A}`));
    expect(addCalls(calls)[0]?.body).toEqual({ fromPostId: POST_ID, removeSource: true });
    expect(toastSuccess).toHaveBeenCalledWith('Post adicionado à fila Dicas de saúde.');
  });

  it('[FIL-02.1] sem ?fila=, "Adicionar à fila" fica ao lado de "Agendar" e pede a fila', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers({
        queues: [queue(), queue({ id: QUEUE_B, name: 'Apresentação', itemCount: 1 })],
        extra: { [`POST ${base}/queues/${QUEUE_B}/items`]: () => json(itemSummary, 201) },
      }),
    );
    const { router } = renderApp(`/l/${LOCATION_A}/posts/${POST_ID}`);

    expect(await screen.findByRole('button', { name: 'Agendar' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Adicionar à fila' }));
    const dialog = await screen.findByRole('dialog', { name: 'Adicionar à fila' });
    // Post salvo e sem mudanças: não salva de novo.
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
    const confirm = within(dialog).getByRole('button', { name: 'Adicionar à fila' });
    await within(dialog).findByRole('radio', { name: /Apresentação/ });
    expect(confirm).toBeDisabled();

    await user.click(within(dialog).getByRole('radio', { name: /Apresentação/ }));
    await user.click(confirm);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/filas/${QUEUE_B}`));
    expect(addCalls(calls)[0]?.path).toBe(`${base}/queues/${QUEUE_B}/items`);
  });

  it('[FIL-02.1] QUEUE_ITEM_INVALID mostra os problemas por conta, como no agendar', async () => {
    const user = userEvent.setup();
    mockApi(
      handlers({
        extra: {
          [`POST ${base}/queues/${QUEUE_A}/items`]: () =>
            apiError(422, 'QUEUE_ITEM_INVALID', 'Inválido', {
              targets: [
                {
                  accountId: fb.id,
                  issues: [{ code: 'CAPTION_TOO_LONG', field: 'caption', message: 'Legenda longa demais.' }],
                },
              ],
            }),
        },
      }),
    );
    renderApp(`/l/${LOCATION_A}/posts/${POST_ID}?fila=${QUEUE_A}&acao=fila`);

    const dialog = await screen.findByRole('dialog', { name: 'Adicionar à fila' });
    await within(dialog).findByRole('radio', { name: /Dicas de saúde/ });
    await user.click(within(dialog).getByRole('button', { name: 'Adicionar à fila' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('O conteúdo não atende às regras de alguma rede. Confira os avisos.');
    expect(alert).toHaveTextContent('Página Alfa: Legenda longa demais.');
  });

  it('[FIL-02.1] sem filas, a escolha oferece "Criar fila"', async () => {
    mockApi(handlers({ queues: [] }));
    renderApp(`/l/${LOCATION_A}/posts/${POST_ID}?acao=fila`);

    const dialog = await screen.findByRole('dialog', { name: 'Adicionar à fila' });
    expect(await within(dialog).findByRole('link', { name: 'Criar fila' })).toHaveAttribute(
      'href',
      `/l/${LOCATION_A}/filas`,
    );
    expect(within(dialog).getByRole('button', { name: 'Adicionar à fila' })).toBeDisabled();
  });

  it('[FIL-02.1] EDITOR não vê "Adicionar à fila"; post já agendado também não', async () => {
    mockApi(handlers({ role: 'EDITOR' }));
    const { unmount } = renderApp(`/l/${LOCATION_A}/posts/${POST_ID}`);
    expect(await screen.findByRole('button', { name: 'Salvar rascunho' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Adicionar à fila' })).not.toBeInTheDocument();
    unmount();

    mockApi(
      handlers({
        detail: post({
          status: 'SCHEDULED',
          scheduledAt: '2026-12-22T12:00:00.000Z',
          targets: [target({ status: 'SCHEDULED', runAt: '2026-12-22T12:00:00.000Z' })],
        }),
      }),
    );
    renderApp(`/l/${LOCATION_A}/posts/${POST_ID}`);
    expect(await screen.findByRole('button', { name: 'Reagendar' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Adicionar à fila' })).not.toBeInTheDocument();
  });
});

describe('composer do item da fila', () => {
  const URL_ITEM = `/l/${LOCATION_A}/filas/${QUEUE_A}/itens/${ITEM_ID}`;
  const template = post({ id: TEMPLATE_ID, queueId: QUEUE_A, version: 5 });

  it('[FIL-02.4] abre o conteúdo do item sem dia nem agendar; salvar manda PUT com a versão e volta à fila', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers({
        extra: {
          [`GET ${base}/queues/${QUEUE_A}/items/${ITEM_ID}`]: () => json(template),
          [`PUT ${base}/queues/${QUEUE_A}/items/${ITEM_ID}`]: (req) =>
            json({ ...template, version: 6, caption: (req.body as { caption: string }).caption }),
        },
      }),
    );
    const { router } = renderApp(URL_ITEM);

    expect(await screen.findByRole('heading', { level: 1, name: 'Editar item da fila' })).toBeInTheDocument();
    const legenda = await screen.findByRole('textbox', { name: 'Legenda' });
    expect(legenda).toHaveValue('Dica de saúde da semana');
    expect(screen.getByRole('link', { name: 'Voltar à fila' })).toHaveAttribute(
      'href',
      `/l/${LOCATION_A}/filas/${QUEUE_A}`,
    );
    expect(screen.queryByText('Dia pretendido')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Agendar|Publicar agora|Adicionar à fila/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Destinos do post' })).not.toBeInTheDocument();

    await user.clear(legenda);
    await user.type(legenda, 'Nova dica');
    await user.click(screen.getByRole('button', { name: 'Salvar item' }));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/filas/${QUEUE_A}`));
    const put = calls.find((call) => call.method === 'PUT');
    expect(put?.body).toMatchObject({ version: 5, caption: 'Nova dica' });
    expect(put?.body).not.toHaveProperty('plannedAt');
    expect(toastSuccess).toHaveBeenCalledWith('Item da fila salvo.');
  });

  it('[FIL-02.4] conflito de versão abre o aviso do composer', async () => {
    const user = userEvent.setup();
    mockApi(
      handlers({
        extra: {
          [`GET ${base}/queues/${QUEUE_A}/items/${ITEM_ID}`]: () => json(template),
          [`PUT ${base}/queues/${QUEUE_A}/items/${ITEM_ID}`]: () =>
            apiError(409, 'POST_VERSION_CONFLICT', 'Conflito'),
        },
      }),
    );
    renderApp(URL_ITEM);

    const legenda = await screen.findByRole('textbox', { name: 'Legenda' });
    await user.type(legenda, '!');
    await user.click(screen.getByRole('button', { name: 'Salvar item' }));
    expect(await screen.findByRole('dialog', { name: 'Outra pessoa salvou este post' })).toBeInTheDocument();
  });

  it('[FIL-02.4] EDITOR vê o item só para leitura', async () => {
    mockApi(
      handlers({
        role: 'EDITOR',
        extra: { [`GET ${base}/queues/${QUEUE_A}/items/${ITEM_ID}`]: () => json(template) },
      }),
    );
    renderApp(URL_ITEM);
    expect(await screen.findByText('Você tem acesso só de leitura.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Salvar item' })).not.toBeInTheDocument();
  });
});

describe('"Reaproveitar na fila"', () => {
  const published = post({
    status: 'PUBLISHED',
    targets: [
      target({
        status: 'PUBLISHED',
        publishedAt: '2026-12-10T12:00:00.000Z',
        permalink: 'https://facebook.com/p/1',
      }),
    ],
  });

  it('[FIL-02.2] nas ações do post publicado copia o conteúdo sem mexer no post (removeSource: false)', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers({
        detail: published,
        extra: { [`POST ${base}/queues/${QUEUE_A}/items`]: () => json(itemSummary, 201) },
      }),
    );
    const { router } = renderApp(`/l/${LOCATION_A}/posts/${POST_ID}`);

    await user.click(await screen.findByRole('button', { name: 'Reaproveitar na fila' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reaproveitar na fila' });
    // Única fila da sub-conta: já vem marcada.
    expect(await within(dialog).findByRole('radio', { name: /Dicas de saúde/ })).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Adicionar à fila' }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('Post adicionado à fila Dicas de saúde.'));
    expect(addCalls(calls)[0]?.body).toEqual({ fromPostId: POST_ID, removeSource: false });
    expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/posts/${POST_ID}`);
    expect(screen.queryByRole('dialog', { name: 'Reaproveitar na fila' })).not.toBeInTheDocument();
  });

  it('[FIL-02.2] EDITOR não vê "Reaproveitar na fila"; rascunho também não', async () => {
    mockApi(handlers({ role: 'EDITOR', detail: published }));
    const { unmount } = renderApp(`/l/${LOCATION_A}/posts/${POST_ID}`);
    expect(await screen.findByRole('heading', { name: 'Destinos do post' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reaproveitar na fila' })).not.toBeInTheDocument();
    unmount();

    mockApi(handlers());
    renderApp(`/l/${LOCATION_A}/posts/${POST_ID}`);
    expect(await screen.findByRole('heading', { name: 'Destinos do post' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reaproveitar na fila' })).not.toBeInTheDocument();
  });

  const metricsItem: MetricsPostItem = {
    targetId: 'bbbbbbbb-0000-4000-8000-000000000000',
    postId: POST_ID,
    accountId: fb.id,
    platform: 'FACEBOOK',
    format: 'TEXT',
    publishedAt: '2026-12-10T12:00:00.000Z',
    captionExcerpt: 'Dica de saúde da semana',
    thumbnail: null,
    permalink: null,
    stage: 'T24H',
    done: false,
    collectedAt: '2026-12-11T12:00:00.000Z',
    views: 100,
    reach: 80,
    likes: 10,
    comments: 2,
    shares: 1,
    saves: 0,
    engagement: 13,
    engagementRate: 0.16,
  };
  const rankingRoutes = [
    {
      path: '/l/:locationId',
      element: (
        <LocationProvider>
          <LocationRoute />
        </LocationProvider>
      ),
      children: [{ index: true, element: <TopPosts items={[metricsItem]} locationId={LOCATION_A} /> }],
    },
  ];

  it('[FIL-02.2] no ranking das Estatísticas, cada post tem "Reaproveitar na fila"', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers({ extra: { [`POST ${base}/queues/${QUEUE_A}/items`]: () => json(itemSummary, 201) } }),
    );
    renderApp(`/l/${LOCATION_A}`, rankingRoutes);

    await user.click(
      await screen.findByRole('button', { name: 'Reaproveitar na fila: Dica de saúde da semana' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Reaproveitar na fila' });
    await within(dialog).findByRole('radio', { name: /Dicas de saúde/ });
    await user.click(within(dialog).getByRole('button', { name: 'Adicionar à fila' }));
    await waitFor(() => expect(addCalls(calls)).toHaveLength(1));
    expect(addCalls(calls)[0]?.body).toEqual({ fromPostId: POST_ID, removeSource: false });
  });

  it('[FIL-02.2] VIEWER não vê o botão no ranking', async () => {
    mockApi(handlers({ role: 'VIEWER' }));
    renderApp(`/l/${LOCATION_A}`, rankingRoutes);
    expect(await screen.findByText('Dica de saúde da semana')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reaproveitar na fila/ })).not.toBeInTheDocument();
  });
});

describe('post da fila no calendário, na lista e no detalhe', () => {
  const names = new Map<string, { name: string }>();
  const calendarItem = (over: Partial<CalendarItem> = {}): CalendarItem => ({
    id: POST_ID,
    status: 'SCHEDULED',
    at: '2026-12-22T12:00:00.000Z',
    isPlanned: false,
    captionPreview: 'Post da terça',
    thumbnail: null,
    mediaCount: 0,
    targets: [],
    conflict: false,
    reschedulable: true,
    seriesId: null,
    queueId: null,
    approvalStatus: 'NONE',
    ...over,
  });
  const summary = (over: Partial<PostSummary> = {}): PostSummary => ({
    id: POST_ID,
    status: 'SCHEDULED',
    scheduledAt: '2026-12-22T12:00:00.000Z',
    plannedAt: null,
    captionPreview: 'Post da terça',
    thumbnailAssetId: null,
    thumbnail: null,
    mediaCount: 0,
    targets: [],
    createdBy: { id: 'u1', name: 'Ana Souza' },
    updatedAt: '2026-12-10T12:00:00.000Z',
    seriesId: null,
    queueId: null,
    approvalStatus: 'NONE',
    ...over,
  });

  it('[FIL-04.2] cartão do calendário marca o post da fila', () => {
    const { unmount } = render(
      <MemoryRouter>
        <PostCard
          item={calendarItem({ queueId: QUEUE_A })}
          timeZone="America/Sao_Paulo"
          accounts={names}
          href="/x"
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole('img', { name: 'Post da fila' })).toBeInTheDocument();
    unmount();

    render(
      <MemoryRouter>
        <PostCard item={calendarItem()} timeZone="America/Sao_Paulo" accounts={names} href="/x" />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('img', { name: 'Post da fila' })).not.toBeInTheDocument();
  });

  it('[FIL-04.2] lista marca o post da fila', () => {
    render(
      <ListView
        posts={[summary({ queueId: QUEUE_A }), summary({ id: 'outro', captionPreview: 'Avulso' })]}
        timeZone="America/Sao_Paulo"
        accounts={names}
      />,
    );
    expect(screen.getAllByRole('img', { name: 'Post da fila' })).toHaveLength(1);
  });

  it('[FIL-04.2] o detalhe do post mostra "Da fila: <nome>" com link para a fila', async () => {
    mockApi(
      handlers({
        detail: post({
          status: 'SCHEDULED',
          scheduledAt: '2026-12-22T12:00:00.000Z',
          queueId: QUEUE_A,
          queue: { id: QUEUE_A, name: 'Dicas de saúde' },
          targets: [target({ status: 'SCHEDULED', runAt: '2026-12-22T12:00:00.000Z' })],
        }),
      }),
    );
    renderApp(`/l/${LOCATION_A}/posts/${POST_ID}`);

    const link = await screen.findByRole('link', { name: 'Dicas de saúde' });
    expect(link).toHaveAttribute('href', `/l/${LOCATION_A}/filas/${QUEUE_A}`);
    expect(link.closest('p')).toHaveTextContent('Da fila: Dicas de saúde');
  });
});
