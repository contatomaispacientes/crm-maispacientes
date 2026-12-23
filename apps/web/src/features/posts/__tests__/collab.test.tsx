import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  COLLAB_MESSAGES,
  type ApprovalInspectResponse,
  type AssetDto,
  type CalendarItem,
  type CalendarResponse,
  type LocationDto,
  type Paginated,
  type PostDetail,
  type PostSummary,
  type PostTargetView,
  type SocialAccountDto,
} from '@crmsociais/shared';
import { json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';
import { postCollaborators } from '../collab';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

const base = `/locations/${LOCATION_A}`;
const POST_ID = '77777777-7777-4777-8777-777777777777';
const URL_POST = `/l/${LOCATION_A}/posts/${POST_ID}`;
const CALENDAR = `/l/${LOCATION_A}/calendario`;

const account = (over: Partial<SocialAccountDto>): SocialAccountDto => ({
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  platform: 'INSTAGRAM',
  type: 'INSTAGRAM_BUSINESS',
  authProvider: 'META_INSTAGRAM',
  name: 'Dra. Alfa',
  username: 'dra.alfa',
  avatarUrl: null,
  status: 'ACTIVE',
  statusReason: null,
  statusReasonLabel: null,
  connectedAt: '2026-11-30T12:00:00.000Z',
  connectedBy: { kind: 'user', name: 'Ana Souza' },
  validity: { kind: 'auto' },
  needsAttention: false,
  canComment: true,
  ...over,
});
const ig = account({});
const fb = account({
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  platform: 'FACEBOOK',
  type: 'FACEBOOK_PAGE',
  authProvider: 'META_FACEBOOK',
  name: 'Página Alfa',
  username: null,
});
const ACCOUNTS = [ig, fb];

const asset = (id: string): AssetDto => ({
  id,
  kind: 'IMAGE',
  fileName: `${id.slice(0, 4)}.jpg`,
  mime: 'image/jpeg',
  sizeBytes: 200_000,
  width: 1080,
  height: 1080,
  durationMs: null,
  status: 'READY',
  publicUrl: `http://media.test/${id}`,
  createdBy: 'Ana Souza',
  createdAt: '2026-12-01T12:00:00.000Z',
});
const img1 = asset('f1111111-1111-4111-8111-111111111111');
const img2 = asset('f2222222-2222-4222-8222-222222222222');

const target = (acc: SocialAccountDto, over: Partial<PostTargetView> = {}): PostTargetView => ({
  id: `${acc.id.slice(0, 8)}-0000-4000-8000-000000000000`,
  accountId: acc.id,
  platform: acc.platform,
  accountName: acc.name,
  format: acc.platform === 'INSTAGRAM' ? 'CAROUSEL' : 'PHOTO',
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
  plannedAt: '2026-12-20T12:00:00.000Z',
  thumbnailAssetId: img1.id,
  thumbnail: null,
  mediaCount: 2,
  createdBy: { id: 'u1', name: 'Ana Souza' },
  updatedAt: '2026-12-10T12:00:00.000Z',
  seriesId: null,
  queueId: null,
  series: null,
  queue: null,
  approvalMode: 'NONE',
  approvalStatus: 'NONE',
  version: 3,
  caption: 'Legenda salva do post',
  firstComment: null,
  mediaAssetIds: [img1.id, img2.id],
  targets: [target(ig)],
  ...over,
});

type Handlers = Record<string, (req: MockRequest) => Response | Promise<Response>>;

function composerApi(detail: PostDetail, extra: Handlers = {}) {
  return mockApi({
    [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', 'MANAGER')),
    [`GET ${base}/social-accounts`]: () => json(ACCOUNTS),
    [`GET ${base}/integration-status`]: () =>
      json({ counts: { ACTIVE: 2, NEEDS_REAUTH: 0, DISCONNECTED: 0 }, actionRequired: [] }),
    [`GET ${base}/posts/${POST_ID}`]: () => json(detail),
    [`GET ${base}/assets/${img1.id}`]: () => json(img1),
    [`GET ${base}/assets/${img2.id}`]: () => json(img2),
    [`GET ${base}/posts/${POST_ID}/approval-events`]: () => json([]),
    ...extra,
  });
}

const redeTabs = () => screen.getByRole('tablist', { name: 'Redes do post' });
const redeTab = (name: RegExp) => within(redeTabs()).getByRole('tab', { name });
const collabInput = () => screen.getByRole('textbox', { name: 'Colaboradores (até 3)' });
const chips = () =>
  within(screen.getByRole('list', { name: 'Colaboradores' }))
    .getAllByRole('listitem')
    .map((item) => item.textContent);

beforeEach(() => signIn('MEMBER'));

describe('composer: colaboradores do Instagram', () => {
  it('[COL-01.1][COL-01.4] o campo e a nota aparecem no Instagram (Carrossel); o Facebook não tem o campo', async () => {
    const user = userEvent.setup();
    composerApi(post({ targets: [target(ig), target(fb)] }));
    renderApp(URL_POST);

    await screen.findByRole('tablist', { name: 'Redes do post' });
    expect(collabInput()).toBeInTheDocument();
    expect(collabInput()).toHaveAccessibleDescription(COLLAB_MESSAGES.INVITE_NOTE);

    await user.click(redeTab(/Facebook/));
    expect(screen.queryByRole('textbox', { name: 'Colaboradores (até 3)' })).not.toBeInTheDocument();
    expect(screen.getByText(COLLAB_MESSAGES.FACEBOOK_NOTE)).toBeInTheDocument();
  });

  it('[COL-01.1] Foto e Reel também têm o campo', async () => {
    const user = userEvent.setup();
    composerApi(post());
    renderApp(URL_POST);
    await screen.findByRole('tablist', { name: 'Redes do post' });

    const format = screen.getByRole('combobox', { name: 'Formato no Instagram' });
    for (const value of ['PHOTO', 'REEL', 'CAROUSEL']) {
      await user.selectOptions(format, value);
      expect(collabInput()).toBeInTheDocument();
    }
  });

  it('[COL-01.1][COL-01.2] @ + Enter ou vírgula vira chip normalizado, removível, e vai em options.collaborators', async () => {
    const user = userEvent.setup();
    const { calls } = composerApi(post(), {
      [`PATCH ${base}/posts/${POST_ID}`]: () => json(post({ version: 4 })),
    });
    renderApp(URL_POST);
    await screen.findByRole('tablist', { name: 'Redes do post' });

    await user.type(collabInput(), '@Dra.Beta{Enter}');
    await user.type(collabInput(), 'clinica_gama,');
    expect(chips()).toEqual(['@dra.betaRemover @dra.beta', '@clinica_gamaRemover @clinica_gama']);
    expect(collabInput()).toHaveValue('');

    await user.click(screen.getByRole('button', { name: 'Remover @clinica_gama' }));
    expect(chips()).toEqual(['@dra.betaRemover @dra.beta']);

    await user.click(screen.getByRole('button', { name: 'Salvar rascunho' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    const body = calls.find((c) => c.method === 'PATCH')!.body as {
      targets: { options: Record<string, unknown> }[];
    };
    expect(body.targets[0]!.options).toEqual({ collaborators: ['dra.beta'] });
  });

  it('[COL-01.2] recusa o 4º, o @ inválido, o repetido e o próprio @ da conta, com a mensagem ao lado', async () => {
    const user = userEvent.setup();
    composerApi(post());
    renderApp(URL_POST);
    await screen.findByRole('tablist', { name: 'Redes do post' });

    await user.type(collabInput(), 'a..b{Enter}');
    expect(collabInput()).toHaveAccessibleDescription(
      new RegExp(COLLAB_MESSAGES.HANDLE_INVALID.slice(0, 30)),
    );
    expect(screen.queryByRole('list', { name: 'Colaboradores' })).not.toBeInTheDocument();

    await user.clear(collabInput());
    await user.type(collabInput(), '@DRA.ALFA{Enter}');
    expect(screen.getByText(COLLAB_MESSAGES.OWN_ACCOUNT)).toBeInTheDocument();

    await user.clear(collabInput());
    await user.type(collabInput(), 'ana{Enter}bia{Enter}');
    await user.type(collabInput(), '@Ana{Enter}');
    expect(screen.getByText(COLLAB_MESSAGES.REPEATED)).toBeInTheDocument();

    await user.clear(collabInput());
    await user.type(collabInput(), 'caio{Enter}');
    expect(chips()).toHaveLength(3);
    await user.type(collabInput(), 'davi{Enter}');
    expect(screen.getByText(COLLAB_MESSAGES.TOO_MANY)).toBeInTheDocument();
    expect(chips()).toHaveLength(3);
  });

  it('[COL-01.2] o próprio @ vindo salvo aparece como erro da validação ao vivo', async () => {
    composerApi(post({ targets: [target(ig, { options: { collaborators: ['dra.alfa'] } })] }));
    renderApp(URL_POST);
    await screen.findByRole('tablist', { name: 'Redes do post' });
    expect(await screen.findAllByText(COLLAB_MESSAGES.OWN_ACCOUNT)).not.toHaveLength(0);
  });

  it('[COL-01.3] formato sem colaboração: o campo some, os colaboradores saem e o aviso explica', async () => {
    composerApi(
      post({ targets: [target(ig, { format: 'TEXT', options: { collaborators: ['dra.beta'] } })] }),
    );
    renderApp(URL_POST);
    await screen.findByRole('tablist', { name: 'Redes do post' });

    expect(await screen.findByText(COLLAB_MESSAGES.FORMAT_CHANGED)).toHaveAttribute('role', 'status');
    expect(screen.queryByRole('textbox', { name: 'Colaboradores (até 3)' })).not.toBeInTheDocument();
  });

  it('[COL-05.3] no Facebook, a nota lembra que só o Instagram sai em colaboração', async () => {
    const user = userEvent.setup();
    composerApi(post({ targets: [target(ig, { options: { collaborators: ['dra.beta'] } }), target(fb)] }));
    renderApp(URL_POST);
    await screen.findByRole('tablist', { name: 'Redes do post' });

    await user.click(redeTab(/Facebook/));
    expect(
      screen.getByText(`${COLLAB_MESSAGES.FACEBOOK_NOTE} ${COLLAB_MESSAGES.FACEBOOK_NOTE_WITH_INSTAGRAM}`),
    ).toBeInTheDocument();
  });
});

describe('post publicado: convites de colaboração', () => {
  it('[COL-03.2] cada @ com o status e a data da leitura; sem leitura, "Aguardando leitura"; e a dica', async () => {
    const published = target(ig, {
      status: 'PUBLISHED',
      publishedAt: '2026-12-20T12:00:00.000Z',
      options: { collaborators: ['ana', 'bia', 'caio'] },
      collaborators: ['ana', 'bia', 'caio'],
    });
    composerApi(
      post({
        status: 'PUBLISHED',
        targets: [published],
        collabInvites: [
          {
            targetId: published.id,
            username: 'ana',
            status: 'ACCEPTED',
            checkedAt: '2026-12-21T13:00:00.000Z',
          },
          {
            targetId: published.id,
            username: 'bia',
            status: 'DECLINED',
            checkedAt: '2026-12-21T13:00:00.000Z',
          },
        ],
      }),
    );
    renderApp(URL_POST);

    const list = await screen.findByRole('list', { name: 'Convites de colaboração' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^@anaAceitolido em 21\/12\/2026/),
      expect.stringMatching(/^@biaRecusadolido em 21\/12\/2026/),
      '@caioAguardando leitura',
    ]);
    expect(screen.getByText(COLLAB_MESSAGES.INVITE_HINT)).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------
// Calendário, lista e filtro
// ---------------------------------------------------------------------------------------------

const summary: PostSummary = {
  id: '10000000-0000-4000-8000-000000000001',
  status: 'SCHEDULED',
  scheduledAt: '2026-12-14T21:05:00.000Z',
  plannedAt: '2026-12-14T21:05:00.000Z',
  captionPreview: 'Post em parceria',
  thumbnailAssetId: null,
  thumbnail: null,
  mediaCount: 0,
  targets: [
    {
      id: 't1',
      accountId: ig.id,
      platform: 'INSTAGRAM',
      status: 'SCHEDULED',
      collaborators: ['dra.beta', 'clinica_gama'],
    },
  ],
  createdBy: { id: 'u1', name: 'Ana' },
  updatedAt: '2026-12-10T12:00:00.000Z',
  seriesId: null,
  queueId: null,
  approvalStatus: 'NONE',
};
const solo: PostSummary = {
  ...summary,
  id: '10000000-0000-4000-8000-000000000002',
  captionPreview: 'Post só da clínica',
  targets: [{ id: 't2', accountId: ig.id, platform: 'INSTAGRAM', status: 'SCHEDULED', collaborators: [] }],
};
const calendarItem = (from: PostSummary): CalendarItem => ({
  id: from.id,
  status: from.status,
  at: from.scheduledAt!,
  isPlanned: false,
  captionPreview: from.captionPreview,
  thumbnail: null,
  mediaCount: 0,
  targets: from.targets.map((t) => ({ ...t, holdReason: null, failureReason: null })),
  conflict: false,
  reschedulable: true,
  seriesId: null,
  approvalStatus: 'NONE',
});

function calendarApi() {
  const loc = location(LOCATION_A, 'Clínica Alfa');
  return mockApi({
    [`GET ${base}`]: () => json(loc),
    'GET /locations': () =>
      json({ items: [loc], page: 1, pageSize: 50, total: 1 } satisfies Paginated<LocationDto>),
    [`GET ${base}/social-accounts`]: () => json(ACCOUNTS),
    [`GET ${base}/integration-status`]: () =>
      json({ counts: { ACTIVE: 2, NEEDS_REAUTH: 0, DISCONNECTED: 0 }, actionRequired: [] }),
    [`GET ${base}/posts`]: () => json({ items: [summary, solo], page: 1, pageSize: 50, total: 2 }),
    [`GET ${base}/posts/calendar`]: () =>
      json({
        timezone: 'America/Sao_Paulo',
        items: [calendarItem(summary), calendarItem(solo)],
        truncated: false,
        days: [{ date: '2026-12-14', count: 2 }],
      } satisfies CalendarResponse),
  });
}

const BADGE = 'Em colaboração com @dra.beta, @clinica_gama';

describe('calendário e lista: selo e filtro "Em colaboração"', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
    signIn('OWNER');
  });
  afterEach(() => vi.useRealTimers());

  it('[COL-04.1] o selo "Collab" aparece no cartão do Mês e na Lista, com os @ no rótulo e na dica', async () => {
    calendarApi();
    const { unmount } = renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);

    const badges = await screen.findAllByRole('img', { name: BADGE });
    expect(badges).toHaveLength(1);
    expect(badges[0]).toHaveAttribute('title', BADGE);
    expect(badges[0]).toHaveTextContent('Collab');
    unmount();

    calendarApi();
    renderApp(`${CALENDAR}?visao=lista&data=2026-12-14`);
    expect((await screen.findAllByRole('img', { name: BADGE })).length).toBeGreaterThan(0);
  });

  it('[COL-04.1] o selo aparece também na Semana', async () => {
    calendarApi();
    renderApp(`${CALENDAR}?visao=semana&data=2026-12-14`);
    expect(await screen.findAllByRole('img', { name: BADGE })).toHaveLength(1);
  });

  it('[COL-04.2] o filtro "Em colaboração" lê e escreve a URL e vai para a consulta', async () => {
    const user = userEvent.setup();
    const { calls } = calendarApi();
    const { router } = renderApp(`${CALENDAR}?visao=mes&data=2026-12-14&colab=sim`);

    const select = await screen.findByRole('combobox', { name: 'Em colaboração' });
    expect(select).toHaveValue('yes');
    await waitFor(() =>
      expect(
        calls
          .filter((c) => c.path === `${base}/posts/calendar`)
          .at(-1)
          ?.query.get('collab'),
      ).toBe('yes'),
    );

    await user.selectOptions(select, 'no');
    expect(new URLSearchParams(router.state.location.search).get('colab')).toBe('nao');

    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }));
    expect(new URLSearchParams(router.state.location.search).get('colab')).toBeNull();

    await user.click(
      within(screen.getByRole('group', { name: 'Visão' })).getByRole('button', { name: 'Lista' }),
    );
    await user.selectOptions(screen.getByRole('combobox', { name: 'Em colaboração' }), 'yes');
    await waitFor(() =>
      expect(
        calls
          .filter((c) => c.path === `${base}/posts`)
          .at(-1)
          ?.query.get('collab'),
      ).toBe('yes'),
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Aprovação: prévia interna e link do cliente
// ---------------------------------------------------------------------------------------------

describe('aprovação: selo "Collab"', () => {
  it('[COL-04.1] a faixa de aprovação interna mostra o selo', async () => {
    composerApi(
      post({
        approvalMode: 'INTERNAL',
        approvalStatus: 'PENDING_INTERNAL',
        targets: [target(ig, { options: { collaborators: ['dra.beta'] }, collaborators: ['dra.beta'] })],
      }),
    );
    renderApp(URL_POST);
    const bar = (await screen.findByRole('heading', { name: 'Aprovação' })).closest('section')!;
    expect(within(bar).getByRole('img', { name: 'Em colaboração com @dra.beta' })).toBeInTheDocument();
  });

  it('[COL-04.1] a página do cliente mostra o selo no post em colaboração', async () => {
    const TOKEN = `${'A'.repeat(22)}.${'B'.repeat(22)}.${'C'.repeat(43)}`;
    const page: ApprovalInspectResponse = {
      agencyName: 'Mais Pacientes',
      locationName: 'Clínica Alfa',
      timezone: 'America/Sao_Paulo',
      fromDate: '2027-01-01',
      toDate: '2027-01-31',
      clientName: 'Dra. Ana',
      posts: [
        {
          id: '11111111-aaaa-4aaa-8aaa-111111111111',
          version: 1,
          at: '2027-01-04T13:00:00.000Z',
          status: 'PENDING_CLIENT',
          targets: [
            {
              platform: 'INSTAGRAM',
              accountName: 'Dra. Alfa',
              accountAvatarUrl: null,
              format: 'PHOTO',
              caption: 'Post em parceria',
              firstComment: null,
              collaborators: ['dra.beta'],
            },
          ],
          media: [{ url: 'http://media.test/foto.jpg', kind: 'IMAGE', width: 1080, height: 1080 }],
          lastClientComment: null,
        },
      ],
      counts: { total: 1, approved: 0, pending: 1, changesRequested: 0 },
    };
    sessionStorage.clear();
    mockApi({ 'POST /approval-links/inspect': () => json(page) });
    renderApp(`/aprovar#${TOKEN}`);

    const badge = await screen.findByRole('img', { name: 'Em colaboração com @dra.beta' });
    expect(badge.closest('article')).not.toBeNull();
  });
});

describe('selo: destinos cancelados', () => {
  it('[COL-04.1] postCollaborators ignora destino cancelado, como o filtro do servidor', () => {
    const targets = [
      { status: 'CANCELED', collaborators: ['cancelado.ig'] },
      { status: 'SCHEDULED', collaborators: ['vivo.ig'] },
      { collaborators: ['sem.status'] },
    ];
    expect(postCollaborators(targets)).toEqual(['vivo.ig', 'sem.status']);
    expect(postCollaborators([{ status: 'CANCELED', collaborators: ['so.cancelado'] }])).toEqual([]);
  });
});
