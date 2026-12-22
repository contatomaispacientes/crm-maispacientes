import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import {
  NATIVE_POST_REMOVE_CONFIRM,
  type CalendarItem,
  type CalendarResponse,
  type CategoryListResponse,
  type IntegrationStatus,
  type LocationDto,
  type Paginated,
  type PostDetail,
  type PostSummary,
  type PostTargetView,
  type SocialAccountDto,
  type TagListResponse,
} from '@crmsociais/shared';
import { json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const toastSuccess = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: toastSuccess } }));

const base = `/locations/${LOCATION_A}`;
const ACCOUNT_IG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NATIVE_ID = '10000000-0000-4000-8000-000000000001';
const OWN_ID = '10000000-0000-4000-8000-000000000002';
const PERMALINK = 'https://www.instagram.com/p/nativo';
const CATEGORY_ID = '33333333-3333-4333-8333-333333333333';

const account: SocialAccountDto = {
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
};
const noAttention: IntegrationStatus = {
  counts: { ACTIVE: 1, NEEDS_REAUTH: 0, DISCONNECTED: 0 },
  actionRequired: [],
};
const categories: CategoryListResponse = {
  items: [{ id: CATEGORY_ID, name: 'Dica de saúde', color: 'GREEN', archived: false, postCount: 0 }],
};
const tags: TagListResponse = { items: [] };

/** O campo `native` e o `permalink` do destino chegam pela tarefa 5; aqui, lidos da resposta. */
const calendarItem = (overrides: Partial<CalendarItem> & Record<string, unknown>): CalendarItem =>
  ({
    id: OWN_ID,
    status: 'SCHEDULED',
    at: '2026-12-14T17:30:00.000Z',
    isPlanned: false,
    captionPreview: 'Post agendado aqui',
    thumbnail: null,
    mediaCount: 0,
    targets: [
      {
        id: 't-own',
        accountId: ACCOUNT_IG,
        platform: 'INSTAGRAM',
        status: 'SCHEDULED',
        holdReason: null,
        failureReason: null,
      },
    ],
    conflict: false,
    reschedulable: true,
    seriesId: null,
    queueId: null,
    approvalStatus: 'NONE',
    ...overrides,
  }) as CalendarItem;

const nativeCalendarItem = calendarItem({
  id: NATIVE_ID,
  status: 'PUBLISHED',
  at: '2026-12-15T13:00:00.000Z',
  captionPreview: 'Post antigo do perfil',
  native: true,
  origin: 'NATIVE',
  // Mesmo que o servidor diga reagendável, o nativo nunca arrasta (HIS-02.9).
  reschedulable: true,
  targets: [
    {
      id: 't-native',
      accountId: ACCOUNT_IG,
      platform: 'INSTAGRAM',
      status: 'PUBLISHED',
      holdReason: null,
      failureReason: null,
      permalink: PERMALINK,
    } as CalendarItem['targets'][number],
  ],
});

const summary = (overrides: Partial<PostSummary> & Record<string, unknown>): PostSummary =>
  ({
    id: OWN_ID,
    status: 'SCHEDULED',
    scheduledAt: '2026-12-15T21:05:00.000Z',
    plannedAt: null,
    captionPreview: 'Post agendado aqui',
    thumbnailAssetId: null,
    thumbnail: null,
    mediaCount: 0,
    targets: [{ id: 't-own', accountId: ACCOUNT_IG, platform: 'INSTAGRAM', status: 'SCHEDULED' }],
    createdBy: { id: 'u1', name: 'Ana' },
    updatedAt: '2026-12-10T12:00:00.000Z',
    seriesId: null,
    queueId: null,
    approvalStatus: 'NONE',
    origin: 'COMPOSER',
    ...overrides,
  }) as PostSummary;

const nativeSummary = summary({
  id: NATIVE_ID,
  status: 'PUBLISHED',
  scheduledAt: '2026-12-15T13:00:00.000Z',
  captionPreview: 'Post antigo do perfil',
  native: true,
  origin: 'NATIVE',
  targets: [
    {
      id: 't-native',
      accountId: ACCOUNT_IG,
      platform: 'INSTAGRAM',
      status: 'PUBLISHED',
      permalink: PERMALINK,
    } as PostSummary['targets'][number],
  ],
});

const publishedTarget: PostTargetView = {
  id: 't-native',
  accountId: ACCOUNT_IG,
  platform: 'INSTAGRAM',
  accountName: 'Dra. Alfa',
  format: 'PHOTO',
  captionOverride: null,
  options: {},
  status: 'PUBLISHED',
  runAt: '2026-12-15T13:00:00.000Z',
  holdReason: null,
  failureReason: null,
  failureMessage: null,
  attempts: 0,
  publishedAt: '2026-12-15T13:00:00.000Z',
  permalink: PERMALINK,
  firstCommentOverride: null,
  comment: null,
};
const nativeDetail = {
  id: NATIVE_ID,
  status: 'PUBLISHED',
  scheduledAt: '2026-12-15T13:00:00.000Z',
  plannedAt: null,
  thumbnailAssetId: null,
  thumbnail: null,
  mediaCount: 0,
  createdBy: { id: 'u1', name: 'Ana Souza' },
  updatedAt: '2026-12-22T12:00:00.000Z',
  seriesId: null,
  queueId: null,
  series: null,
  queue: null,
  approvalMode: 'INTERNAL',
  approvalStatus: 'NONE',
  version: 1,
  caption: 'Post antigo do perfil, com a legenda da rede',
  firstComment: null,
  mediaAssetIds: [],
  targets: [publishedTarget],
  labels: { category: null, tags: [] },
  origin: 'NATIVE',
  native: true,
} as PostDetail;

type Handler = (req: MockRequest) => Response | Promise<Response>;

function setup(extra: Record<string, Handler> = {}) {
  const loc = location(LOCATION_A, 'Clínica Alfa', 'MANAGER');
  return mockApi({
    [`GET ${base}`]: () => json(loc),
    'GET /locations': () =>
      json({ items: [loc], page: 1, pageSize: 50, total: 1 } satisfies Paginated<LocationDto>),
    [`GET ${base}/social-accounts`]: () => json([account]),
    [`GET ${base}/integration-status`]: () => json(noAttention),
    [`GET ${base}/categories`]: () => json(categories),
    [`GET ${base}/tags`]: () => json(tags),
    ...extra,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
  toastSuccess.mockReset();
  signIn('MEMBER');
});
afterEach(() => {
  vi.useRealTimers();
});

describe('calendário e lista: posts publicados na rede', () => {
  it('[HIS-02.9] o card do calendário tem o selo, a prévia traz o link e o nativo não arrasta', async () => {
    const user = userEvent.setup();
    setup({
      [`GET ${base}/posts/calendar`]: () =>
        json({
          timezone: 'America/Sao_Paulo',
          items: [calendarItem({}), nativeCalendarItem],
          truncated: false,
          days: [],
        } satisfies CalendarResponse),
      [`GET ${base}/posts/conflicts`]: () => json([]),
    });
    renderApp(`/l/${LOCATION_A}/calendario?visao=mes&data=2026-12-14`);

    const card = await screen.findByRole('link', { name: /Post antigo do perfil/ });
    expect(card).toHaveTextContent('Publicado na rede');
    // Só o post agendado pelo sistema ganha "Mover para…" (arrastável).
    expect(screen.getAllByRole('button', { name: 'Mover para…' })).toHaveLength(1);
    expect(card.closest('[data-dragging]')).toBeNull();

    await user.hover(card);
    const box = (await screen.findByRole('list', { name: 'Status por conta' })).parentElement!;
    expect(within(box).getByText('Publicado na rede')).toBeInTheDocument();
    expect(within(box).getByRole('link', { name: /Ver na rede/ })).toHaveAttribute('href', PERMALINK);
  });

  it('[HIS-02.9] a lista mostra o selo e o link, e o nativo fica fora da seleção em massa', async () => {
    const user = userEvent.setup();
    setup({
      [`GET ${base}/posts`]: () =>
        json({ items: [summary({}), nativeSummary], page: 1, pageSize: 50, total: 2 }),
      [`GET ${base}/posts/ids`]: () => json({ ids: [OWN_ID], total: 1 }),
    });
    renderApp(`/l/${LOCATION_A}/calendario?visao=lista&data=2026-12-14`);

    const nativeRow = (await screen.findByText('Post antigo do perfil')).closest('tr, li') as HTMLElement;
    expect(within(nativeRow).getByText('Publicado na rede', { selector: 'span' })).toBeInTheDocument();
    expect(within(nativeRow).getByRole('link', { name: /Ver na rede/ })).toHaveAttribute('href', PERMALINK);
    const box = within(nativeRow).getByRole('checkbox', {
      name: 'Publicado na rede: fica fora das ações em massa',
    });
    expect(box).toBeDisabled();

    // "Selecionar página" escolhe só o post do sistema.
    await user.click(screen.getByRole('button', { name: 'Selecionar página' }));
    expect(
      within(screen.getByRole('region', { name: 'Seleção e ações em massa' })).getByText(
        '1 post selecionado',
      ),
    ).toBeInTheDocument();
    expect(box).not.toBeChecked();
  });
});

describe('composer: post publicado na rede', () => {
  const postRoutes = (extra: Record<string, Handler> = {}) =>
    setup({ [`GET ${base}/posts/${NATIVE_ID}`]: () => json(nativeDetail), ...extra });

  it('[HIS-02.9] abre em modo leitura, com selo e link, sem aprovar; categoria e tags seguem editáveis', async () => {
    const user = userEvent.setup();
    const { calls } = postRoutes({
      [`PUT ${base}/posts/${NATIVE_ID}/labels`]: () => json({}),
    });
    renderApp(`/l/${LOCATION_A}/posts/${NATIVE_ID}`);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Post publicado na rede' }),
    ).toBeInTheDocument();
    const notice = screen.getByRole('region', { name: 'Publicado na rede' });
    expect(notice).toHaveTextContent('somente leitura');
    expect(within(notice).getByRole('link', { name: /Ver na rede/ })).toHaveAttribute('href', PERMALINK);

    expect(await screen.findByRole('textbox', { name: 'Legenda' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Salvar/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Agendar|Publicar agora/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /aprovação/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reaproveitar na fila/ })).not.toBeInTheDocument();

    const category = screen.getByRole('combobox', { name: 'Categoria' });
    expect(category).toBeEnabled();
    await waitFor(() =>
      expect(within(category).getByRole('option', { name: 'Dica de saúde' })).toBeInTheDocument(),
    );
    await user.selectOptions(category, CATEGORY_ID);
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ categoryId: CATEGORY_ID, tagIds: [] }),
    );
  });

  it('[HIS-02.8] "Remover do CRM" confirma com o texto da spec e apaga só no CRM', async () => {
    const user = userEvent.setup();
    const { calls } = postRoutes({
      [`DELETE ${base}/posts/${NATIVE_ID}`]: () => new Response(null, { status: 204 }),
      [`GET ${base}/posts/calendar`]: () =>
        json({ timezone: 'America/Sao_Paulo', items: [], truncated: false, days: [] }),
    });
    const { router } = renderApp(`/l/${LOCATION_A}/posts/${NATIVE_ID}`);

    await user.click(await screen.findByRole('button', { name: 'Remover do CRM' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Remover este post do CRM?' });
    expect(dialog).toHaveTextContent(NATIVE_POST_REMOVE_CONFIRM);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);

    await user.click(within(dialog).getByRole('button', { name: 'Remover do CRM' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('Post removido do CRM.'));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/calendario`));
  });

  it('[HIS-02.9] o post nativo sem capa não mostra "problemas para corrigir" (nada a agendar)', async () => {
    // Achado no E2E da tarefa 7: o Instagram sem mídia caía na validação de agendamento.
    postRoutes();
    renderApp(`/l/${LOCATION_A}/posts/${NATIVE_ID}`);
    await screen.findByRole('region', { name: 'Publicado na rede' });
    await screen.findByRole('textbox', { name: 'Legenda' });

    expect(screen.queryByText(/problemas? para corrigir/)).not.toBeInTheDocument();
    expect(screen.queryByText(/leva 1 mídia|precisa de/i)).not.toBeInTheDocument();
  });

  it('[HIS-02.9] o composer do post nativo não tem violações de acessibilidade', async () => {
    postRoutes();
    const { container } = renderApp(`/l/${LOCATION_A}/posts/${NATIVE_ID}`);
    await screen.findByRole('region', { name: 'Publicado na rede' });

    const { violations } = await axe(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((v) => v.id)).toEqual([]);
  });
});
