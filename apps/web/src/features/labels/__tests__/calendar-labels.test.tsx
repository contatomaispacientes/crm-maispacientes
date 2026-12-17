import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import type {
  BulkResult,
  CalendarItem,
  CalendarResponse,
  CategoryItem,
  IntegrationStatus,
  LocationDto,
  LocationRole,
  Paginated,
  PostSummary,
  SocialAccountDto,
  TagItem,
} from '@crmsociais/shared';
import { json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const base = `/locations/${LOCATION_A}`;
const CALENDAR = `/l/${LOCATION_A}/calendario`;
const ACCOUNT_IG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAT_DICA = 'c0000000-0000-4000-8000-000000000001';
const CAT_OLD = 'c0000000-0000-4000-8000-000000000002';
const TAG_CARDIO = 'd0000000-0000-4000-8000-000000000001';
const TAG_PEDI = 'd0000000-0000-4000-8000-000000000002';
const TAG_VERAO = 'd0000000-0000-4000-8000-000000000003';

const accounts: SocialAccountDto[] = [
  {
    id: ACCOUNT_IG,
    platform: 'INSTAGRAM',
    type: 'INSTAGRAM_BUSINESS',
    authProvider: 'META_FACEBOOK',
    name: 'Dra. Alfa',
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
  },
];

const categories: CategoryItem[] = [
  { id: CAT_DICA, name: 'Dica de saúde', color: 'GREEN', archived: false, postCount: 1 },
  { id: CAT_OLD, name: 'Campanha antiga', color: 'RED', archived: true, postCount: 0 },
];
const tags: TagItem[] = [
  { id: TAG_CARDIO, name: 'cardiologia', postCount: 1 },
  { id: TAG_PEDI, name: 'pediatria', postCount: 1 },
  { id: TAG_VERAO, name: 'verão', postCount: 1 },
];

const labeled: PostSummary = {
  id: '10000000-0000-4000-8000-000000000001',
  status: 'SCHEDULED',
  scheduledAt: '2026-12-15T21:05:00.000Z',
  plannedAt: null,
  captionPreview: 'Dica de saúde para o verão',
  thumbnailAssetId: null,
  thumbnail: null,
  mediaCount: 0,
  targets: [{ id: 't1', accountId: ACCOUNT_IG, platform: 'INSTAGRAM', status: 'SCHEDULED' }],
  createdBy: { id: 'u1', name: 'Ana' },
  updatedAt: '2026-12-10T12:00:00.000Z',
  seriesId: null,
  queueId: 'f0000000-0000-4000-8000-000000000001',
  approvalStatus: 'NONE',
  labels: {
    category: { id: CAT_DICA, name: 'Dica de saúde', color: 'GREEN' },
    tags: [
      { id: TAG_CARDIO, name: 'cardiologia' },
      { id: TAG_PEDI, name: 'pediatria' },
      { id: TAG_VERAO, name: 'verão' },
    ],
  },
  origin: 'QUEUE',
};
const plain: PostSummary = {
  ...labeled,
  id: '10000000-0000-4000-8000-000000000002',
  captionPreview: 'Post do composer',
  queueId: null,
  labels: { category: null, tags: [] },
  origin: 'CSV',
};

const item = (post: PostSummary): CalendarItem => ({
  id: post.id,
  status: post.status,
  at: post.scheduledAt!,
  isPlanned: false,
  captionPreview: post.captionPreview,
  thumbnail: null,
  mediaCount: 0,
  targets: post.targets.map((target) => ({ ...target, holdReason: null, failureReason: null })),
  conflict: false,
  reschedulable: true,
  seriesId: post.seriesId,
  queueId: post.queueId,
  approvalStatus: 'NONE',
  labels: post.labels,
  origin: post.origin,
});

const noAttention: IntegrationStatus = {
  counts: { ACTIVE: 1, NEEDS_REAUTH: 0, DISCONNECTED: 0 },
  actionRequired: [],
};

function setup(bulk?: (req: MockRequest) => Response, role?: LocationRole) {
  if (role) signIn('MEMBER');
  const loc = location(LOCATION_A, 'Clínica Alfa', role);
  return mockApi({
    [`GET ${base}`]: () => json(loc),
    'GET /locations': () =>
      json({ items: [loc], page: 1, pageSize: 50, total: 1 } satisfies Paginated<LocationDto>),
    [`GET ${base}/social-accounts`]: () => json(accounts),
    [`GET ${base}/integration-status`]: () => json(noAttention),
    [`GET ${base}/categories`]: () => json({ items: categories }),
    [`GET ${base}/tags`]: () => json({ items: tags }),
    [`GET ${base}/posts`]: () => json({ items: [labeled, plain], page: 1, pageSize: 50, total: 2 }),
    [`GET ${base}/posts/calendar`]: () =>
      json({
        timezone: 'America/Sao_Paulo',
        items: [item(labeled), item(plain)],
        truncated: false,
        days: [{ date: '2026-12-15', count: 2 }],
      } satisfies CalendarResponse),
    [`POST ${base}/posts/bulk`]:
      bulk ??
      ((req) =>
        json({
          total: (req.body as { postIds: string[] }).postIds.length,
          succeeded: (req.body as { postIds: string[] }).postIds.length,
          failed: [],
        } satisfies BulkResult)),
  });
}

function wideScreen() {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: /min-width:\s*(\d+)px/.test(query) ? 1440 >= Number(/(\d+)px/.exec(query)![1]) : false,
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

const lastQuery = (calls: MockRequest[], path: string) => calls.filter((c) => c.path === path).at(-1)?.query;
const search = (router: ReturnType<typeof renderApp>['router']) =>
  Object.fromEntries(new URLSearchParams(router.state.location.search));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
  signIn('OWNER');
  wideScreen();
  toast.error.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('calendário: categoria, tags e origem (CAT-04.1, CAT-03.6)', () => {
  it('[CAT-04.1] o cartão mostra a cor da categoria com o nome no rótulo acessível', async () => {
    setup();
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);

    const dot = await screen.findByRole('img', { name: 'Categoria: Dica de saúde' });
    expect(dot).toHaveStyle({ backgroundColor: '#16a34a' });
    // O post sem categoria não tem a bolinha.
    expect(screen.getAllByRole('img', { name: /^Categoria:/ })).toHaveLength(1);
  });

  it('[CAT-04.1][CAT-03.6] a Lista tem as colunas Categoria, Tags (até 2 e "+N") e Origem', async () => {
    setup();
    renderApp(`${CALENDAR}?visao=lista&data=2026-12-14`);

    const table = await screen.findByRole('table', { name: 'Posts' });
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((th) => th.textContent);
    expect(headers).toEqual(expect.arrayContaining(['Categoria', 'Tags', 'Origem']));

    const [first, second] = within(table).getAllByRole('row').slice(1);
    expect(within(first!).getByText('Dica de saúde')).toBeInTheDocument();
    const chips = within(first!).getByRole('list', { name: 'Tags' });
    expect(within(chips).getByText('cardiologia')).toBeInTheDocument();
    expect(within(chips).getByText('pediatria')).toBeInTheDocument();
    expect(within(chips).getByText('+1')).toBeInTheDocument();
    expect(within(chips).getByText('e mais verão')).toBeInTheDocument();
    expect(within(first!).getByText('Fila')).toBeInTheDocument();

    expect(within(second!).getByText('Sem categoria')).toBeInTheDocument();
    expect(within(second!).getByText('Sem tags')).toBeInTheDocument();
    expect(within(second!).getByText('Importação CSV')).toBeInTheDocument();

    const { violations } = await axe(document.body, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((v) => v.id)).toEqual([]);
  });
});

describe('calendário: filtros na URL (CAT-04.2)', () => {
  it('[CAT-04.2] abrir a URL com categoria, tags e origens filtra o calendário e a Lista', async () => {
    const { calls } = setup();
    renderApp(
      `${CALENDAR}?visao=mes&data=2026-12-14&categorias=${CAT_DICA},NONE&tags=${TAG_CARDIO}&origens=QUEUE,CSV`,
    );

    await waitFor(() => expect(lastQuery(calls, `${base}/posts/calendar`)).toBeDefined());
    const query = lastQuery(calls, `${base}/posts/calendar`)!;
    expect(query.get('categoryIds')).toBe(`${CAT_DICA},NONE`);
    expect(query.get('tagIds')).toBe(TAG_CARDIO);
    expect(query.get('origins')).toBe('QUEUE,CSV');
    expect(screen.getByRole('button', { name: 'Categoria: 2 selecionados' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tags: 1 selecionado' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Origem: 2 selecionados' })).toBeInTheDocument();
  });

  it('[CAT-04.2] escolher nos filtros grava na URL; a arquivada também aparece; "Limpar filtros" tira tudo', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    const { router } = renderApp(`${CALENDAR}?visao=lista&data=2026-12-14`);
    await screen.findByRole('table', { name: 'Posts' });

    await user.click(screen.getByRole('button', { name: 'Categoria' }));
    const categoryPanel = screen.getByRole('dialog', { name: 'Filtrar por categoria' });
    expect(within(categoryPanel).getByRole('checkbox', { name: /Campanha antiga/ })).toBeInTheDocument();
    await user.click(within(categoryPanel).getByRole('checkbox', { name: 'Sem categoria' }));
    await user.click(within(categoryPanel).getByRole('checkbox', { name: /Dica de saúde/ }));
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'Tags' }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'Filtrar por tags' })).getByRole('checkbox', {
        name: 'pediatria',
      }),
    );
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'Origem' }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'Filtrar por origem' })).getByRole('checkbox', {
        name: 'Recorrente',
      }),
    );
    await user.keyboard('{Escape}');

    expect(search(router)).toMatchObject({
      categorias: `NONE,${CAT_DICA}`,
      tags: TAG_PEDI,
      origens: 'RECURRING',
    });
    await waitFor(() => expect(lastQuery(calls, `${base}/posts`)?.get('origins')).toBe('RECURRING'));
    expect(lastQuery(calls, `${base}/posts`)?.get('categoryIds')).toBe(`NONE,${CAT_DICA}`);
    expect(lastQuery(calls, `${base}/posts`)?.get('tagIds')).toBe(TAG_PEDI);

    await user.click(screen.getAllByRole('button', { name: 'Limpar filtros' })[0]!);
    expect(search(router)).toEqual({ visao: 'lista', data: '2026-12-14' });
  });
});

describe('filtros com categoria ou tag apagada (CAT-06.2)', () => {
  const GONE_CAT = 'c0000000-0000-4000-8000-0000000000ff';
  const GONE_TAG = 'd0000000-0000-4000-8000-0000000000ff';

  it('[CAT-06.2] a Lista tira da URL os ids que não existem mais antes de consultar', async () => {
    const { calls } = setup();
    const { router } = renderApp(
      `${CALENDAR}?visao=lista&data=2026-12-14&categorias=NONE,${GONE_CAT},${CAT_OLD}&tags=${GONE_TAG},${TAG_PEDI}`,
    );
    await screen.findByRole('table', { name: 'Posts' });

    await waitFor(() =>
      expect(search(router)).toMatchObject({ categorias: `NONE,${CAT_OLD}`, tags: TAG_PEDI }),
    );
    const listCalls = calls.filter((c) => c.path === `${base}/posts`);
    expect(listCalls.length).toBeGreaterThan(0);
    // Nenhuma consulta saiu com o id apagado; a arquivada segue valendo (CAT-01.2).
    for (const call of listCalls) {
      expect(call.query?.get('categoryIds')).toBe(`NONE,${CAT_OLD}`);
      expect(call.query?.get('tagIds')).toBe(TAG_PEDI);
    }
  });

  it('[CAT-06.2] a grade do mês também limpa e consulta sem o filtro apagado', async () => {
    const { calls } = setup();
    const { router } = renderApp(
      `${CALENDAR}?visao=mes&data=2026-12-14&categorias=${GONE_CAT}&tags=${GONE_TAG}`,
    );
    await screen.findByRole('img', { name: 'Categoria: Dica de saúde' });

    await waitFor(() => expect(search(router).categorias).toBeUndefined());
    expect(search(router).tags).toBeUndefined();
    const calendarCalls = calls.filter((c) => c.path === `${base}/posts/calendar`);
    expect(calendarCalls.length).toBeGreaterThan(0);
    for (const call of calendarCalls) {
      expect(call.query?.get('categoryIds')).toBeNull();
      expect(call.query?.get('tagIds')).toBeNull();
    }
  });
});

describe('Lista: ações em massa de categoria e tags (CAT-03.5)', () => {
  const bar = () => screen.getByRole('region', { name: 'Seleção e ações em massa' });

  it('[CAT-06.1] o EDITOR marca em massa: "Definir categoria" manda SET_CATEGORY', async () => {
    const user = userEvent.setup();
    const { calls } = setup(undefined, 'EDITOR');
    renderApp(`${CALENDAR}?visao=lista&data=2026-12-14`);
    await screen.findByRole('table', { name: 'Posts' });

    expect(within(bar()).queryByRole('button', { name: 'Apagar' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Selecionar o post “Post do composer”' }));
    await user.click(within(bar()).getByRole('button', { name: 'Definir categoria' }));
    const dialog = screen.getByRole('dialog', { name: 'Definir categoria de 1 post' });
    const select = within(dialog).getByRole('combobox', { name: 'Categoria' });
    await within(select).findByRole('option', { name: 'Dica de saúde' });
    await user.selectOptions(select, 'Dica de saúde');
    await user.click(within(dialog).getByRole('button', { name: 'Definir em 1 post' }));

    await waitFor(() =>
      expect(calls.find((c) => c.path === `${base}/posts/bulk`)?.body).toEqual({
        action: 'SET_CATEGORY',
        postIds: [plain.id],
        categoryId: CAT_DICA,
      }),
    );
  });

  it('[CAT-03.5] "Definir categoria" manda SET_CATEGORY com a categoria ativa escolhida, ou null', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    renderApp(`${CALENDAR}?visao=lista&data=2026-12-14`);
    await screen.findByRole('table', { name: 'Posts' });

    await user.click(within(bar()).getByRole('button', { name: 'Selecionar página' }));
    await user.click(within(bar()).getByRole('button', { name: 'Definir categoria' }));
    const dialog = screen.getByRole('dialog', { name: 'Definir categoria de 2 posts' });
    const select = within(dialog).getByRole('combobox', { name: 'Categoria' });
    await within(select).findByRole('option', { name: 'Dica de saúde' });
    // A arquivada não é escolha (CAT-01.2).
    expect(within(select).queryByRole('option', { name: 'Campanha antiga' })).not.toBeInTheDocument();
    await user.selectOptions(select, 'Dica de saúde');
    await user.click(within(dialog).getByRole('button', { name: 'Definir em 2 posts' }));

    await waitFor(() => expect(calls.some((c) => c.path === `${base}/posts/bulk`)).toBe(true));
    expect(calls.find((c) => c.path === `${base}/posts/bulk`)!.body).toEqual({
      action: 'SET_CATEGORY',
      postIds: [labeled.id, plain.id],
      categoryId: CAT_DICA,
    });
    expect(await screen.findByRole('dialog', { name: '2 de 2 atualizados' })).toBeInTheDocument();
  });

  it('[CAT-03.5] "Sem categoria" manda categoryId nulo', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    renderApp(`${CALENDAR}?visao=lista&data=2026-12-14`);
    await screen.findByRole('table', { name: 'Posts' });

    await user.click(screen.getByRole('checkbox', { name: 'Selecionar o post “Post do composer”' }));
    await user.click(within(bar()).getByRole('button', { name: 'Definir categoria' }));
    const dialog = screen.getByRole('dialog', { name: 'Definir categoria de 1 post' });
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Categoria' }), 'Sem categoria');
    await user.click(within(dialog).getByRole('button', { name: 'Definir em 1 post' }));

    await waitFor(() =>
      expect(calls.find((c) => c.path === `${base}/posts/bulk`)?.body).toEqual({
        action: 'SET_CATEGORY',
        postIds: [plain.id],
        categoryId: null,
      }),
    );
  });

  it('[CAT-03.5] "Adicionar tags" manda ADD_TAGS e mostra o resultado por post', async () => {
    const user = userEvent.setup();
    const { calls } = setup(() =>
      json({
        total: 2,
        succeeded: 1,
        failed: [
          {
            postId: labeled.id,
            captionPreview: labeled.captionPreview,
            code: 'POST_TAG_LIMIT',
            message: 'O post ficaria com mais de 10 tags.',
          },
        ],
      } satisfies BulkResult),
    );
    renderApp(`${CALENDAR}?visao=lista&data=2026-12-14`);
    await screen.findByRole('table', { name: 'Posts' });

    await user.click(within(bar()).getByRole('button', { name: 'Selecionar página' }));
    await user.click(within(bar()).getByRole('button', { name: 'Adicionar tags' }));
    const dialog = screen.getByRole('dialog', { name: 'Adicionar tags a 2 posts' });
    // Sem tag, não envia.
    await user.click(within(dialog).getByRole('button', { name: 'Adicionar a 2 posts' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Digite ao menos uma tag e tecle Enter.');

    // A tag existente vem das sugestões, sem passar pelo `tags/resolve`.
    await waitFor(() => expect(dialog.querySelector('datalist option[value="cardiologia"]')).not.toBeNull());
    await user.type(within(dialog).getByRole('combobox', { name: 'Tags' }), 'Cardiologia{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Adicionar a 2 posts' }));

    await waitFor(() =>
      expect(calls.find((c) => c.path === `${base}/posts/bulk`)?.body).toEqual({
        action: 'ADD_TAGS',
        postIds: [labeled.id, plain.id],
        tagIds: [TAG_CARDIO],
      }),
    );
    const result = await screen.findByRole('dialog', { name: '1 de 2 atualizados' });
    expect(within(result).getByText('O post ficaria com mais de 10 tags.')).toBeInTheDocument();
  });
});
