import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import type { LocationRole, PostDetail, PostTargetView, SocialAccountDto } from '@crmsociais/shared';
import { json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const base = `/locations/${LOCATION_A}`;
const POST_ID = '77777777-7777-4777-8777-777777777777';
const URL_POST = `/l/${LOCATION_A}/posts/${POST_ID}`;

const ig: SocialAccountDto = {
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
};
const fb: SocialAccountDto = {
  ...ig,
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  platform: 'FACEBOOK',
  type: 'FACEBOOK_PAGE',
  authProvider: 'META_FACEBOOK',
  name: 'Página Alfa',
  username: null,
};

const target = (acc: SocialAccountDto, over: Partial<PostTargetView> = {}): PostTargetView => ({
  id: `${acc.id.slice(0, 8)}-0000-4000-8000-000000000000`,
  accountId: acc.id,
  platform: acc.platform,
  accountName: acc.name,
  format: 'PHOTO',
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

const post = (targets: PostTargetView[], over: Partial<PostDetail> = {}): PostDetail => ({
  id: POST_ID,
  status: 'SCHEDULED',
  scheduledAt: '2026-12-20T12:00:00.000Z',
  plannedAt: '2026-12-20T12:00:00.000Z',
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
  version: 3,
  caption: 'Legenda salva',
  firstComment: null,
  mediaAssetIds: [],
  targets,
  ...over,
});

type Handlers = Record<string, (req: MockRequest) => Response | Promise<Response>>;

function handlers(role: LocationRole, detail: () => PostDetail, extra: Handlers = {}): Handlers {
  return {
    [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', role)),
    [`GET ${base}/social-accounts`]: () => json([ig, fb]),
    [`GET ${base}/integration-status`]: () =>
      json({ counts: { ACTIVE: 2, NEEDS_REAUTH: 0, DISCONNECTED: 0 }, actionRequired: [] }),
    [`GET ${base}/posts/${POST_ID}`]: () => json(detail()),
    [`GET ${base}/assets`]: () => json({ items: [], page: 1, pageSize: 48, total: 0 }),
    [`GET ${base}/posts/conflicts`]: () => json([]),
    ...extra,
  };
}

const panel = () => screen.findByRole('region', { name: 'Destinos do post' });
const item = (name: RegExp) =>
  within(screen.getByRole('list', { name: 'Destinos' })).getByRole('listitem', { name });
const detailGets = (calls: MockRequest[]) =>
  calls.filter((c) => c.method === 'GET' && c.path === `${base}/posts/${POST_ID}`).length;

beforeEach(() => signIn('MEMBER'));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('painel dos destinos', () => {
  it('[CMP-07.1] [CMP-07.2] [CMP-07.3] MANAGER: dados do destino, QUEUED em leitura e "Tentar de novo" no FAILED', async () => {
    const user = userEvent.setup();
    const failed = target(fb, {
      status: 'FAILED',
      attempts: 3,
      runAt: '2026-12-10T12:00:00.000Z',
      failureMessage: 'A rede recusou a mídia.',
    });
    const queued = target(ig, { status: 'QUEUED', runAt: '2026-12-20T12:00:00.000Z', attempts: 1 });
    const { calls } = mockApi(
      handlers('MANAGER', () => post([queued, failed]), {
        [`POST ${base}/posts/${POST_ID}/targets/${failed.id}/retry`]: () =>
          json(post([queued, { ...failed, status: 'SCHEDULED' }])),
      }),
    );
    renderApp(URL_POST);
    await panel();

    const ruim = item(/Página Alfa/);
    expect(within(ruim).getByText('Falhou')).toBeInTheDocument();
    expect(within(ruim).getByText('A rede recusou a mídia.')).toBeInTheDocument();
    expect(within(ruim).getByText('3')).toBeInTheDocument();
    expect(within(ruim).getByText('10/12/2026 09:00')).toBeInTheDocument();

    const fila = item(/Dra\. Alfa/);
    expect(within(fila).getByText(/Só leitura\. Na fila para publicar/)).toBeInTheDocument();
    expect(within(fila).queryByRole('button')).not.toBeInTheDocument();
    // Com destino em voo, não dá para cancelar nem apagar o post.
    expect(screen.queryByRole('button', { name: 'Cancelar post' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apagar' })).not.toBeInTheDocument();

    await user.click(within(ruim).getByRole('button', { name: 'Tentar de novo' }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/retry'))).toBe(true));
    await waitFor(() => expect(within(item(/Página Alfa/)).getByText('Agendado')).toBeInTheDocument());
  });

  it('[CMP-07.1] [CMP-11.4] [CMP-11.6] publicado com "Ver na rede"; comentário FAILED com o motivo e o destino publicado', async () => {
    const published = target(ig, {
      status: 'PUBLISHED',
      publishedAt: '2026-12-10T12:00:00.000Z',
      permalink: 'https://instagram.test/p/1',
      comment: { status: 'FAILED', permalink: null, failureMessage: 'A rede recusou o comentário.' },
    });
    const other = target(fb, {
      status: 'PUBLISHED',
      publishedAt: '2026-12-10T12:00:00.000Z',
      permalink: 'https://facebook.test/p/2',
      comment: { status: 'PUBLISHED', permalink: 'https://facebook.test/c/3', failureMessage: null },
    });
    mockApi(handlers('MANAGER', () => post([published, other], { status: 'PUBLISHED' })));
    renderApp(URL_POST);
    await panel();

    const insta = item(/Dra\. Alfa/);
    expect(within(insta).getByText('Publicado')).toBeInTheDocument();
    expect(within(insta).getByRole('link', { name: /Ver na rede/ })).toHaveAttribute(
      'href',
      'https://instagram.test/p/1',
    );
    expect(within(insta).getByText('Não saiu')).toBeInTheDocument();
    expect(within(insta).getByText('A rede recusou o comentário.')).toBeInTheDocument();
    expect(within(item(/Página Alfa/)).getByRole('link', { name: /Ver comentário na rede/ })).toHaveAttribute(
      'href',
      'https://facebook.test/c/3',
    );
  });

  it('[CMP-07.4] [CMP-07.5] retido: "Reconectar conta" e as três ações do vencido', async () => {
    // 14/12/2026 12:00 em São Paulo; só o Date é falso.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
    const user = userEvent.setup();
    const reauth = target(ig, { status: 'ON_HOLD', holdReason: 'ACCOUNT_NEEDS_REAUTH' });
    const overdue = target(fb, {
      status: 'ON_HOLD',
      holdReason: 'OVERDUE',
      runAt: '2026-12-10T12:00:00.000Z',
    });
    const { calls } = mockApi(
      handlers('MANAGER', () => post([reauth, overdue], { status: 'ON_HOLD' }), {
        [`POST ${base}/posts/${POST_ID}/targets/${overdue.id}/resolve`]: () =>
          json(post([reauth, { ...overdue, status: 'SCHEDULED', holdReason: null }])),
      }),
    );
    renderApp(URL_POST);
    await panel();

    const conta = item(/Dra\. Alfa/);
    expect(within(conta).getByText('A conta precisa ser reconectada para publicar.')).toBeInTheDocument();
    expect(within(conta).getByRole('link', { name: 'Reconectar conta' })).toHaveAttribute(
      'href',
      `/l/${LOCATION_A}/contas`,
    );

    const vencido = item(/Página Alfa/);
    expect(within(vencido).getByRole('button', { name: 'Publicar agora' })).toBeInTheDocument();
    expect(within(vencido).getByRole('button', { name: 'Cancelar destino' })).toBeInTheDocument();
    await user.click(within(vencido).getByRole('button', { name: 'Reagendar' }));
    // O diálogo de agendar: calendário do mês, hora em 24 h e o fuso à vista.
    const dialog = await screen.findByRole('dialog', { name: 'Reagendar' });
    expect(within(dialog).getByText(/Página Alfa/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Horários em America\/Sao_Paulo/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /13\/12\/2026/ })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: /15\/12\/2026/ }));
    const hora = within(dialog).getByLabelText('Hora (24 h)');
    await user.clear(hora);
    await user.type(hora, '10:30');
    await user.click(within(dialog).getByRole('button', { name: /^Reagendar$/ }));

    await waitFor(() => {
      const call = calls.find((c) => c.path.endsWith('/resolve'));
      // 10:30 em São Paulo = 13:30 UTC.
      expect(call?.body).toEqual({ action: 'RESCHEDULE', at: '2026-12-15T13:30:00.000Z' });
    });
  });

  it('[CMP-07.6] papéis: MANAGER cancela com confirmação; EDITOR só apaga rascunho; VIEWER nenhuma ação', async () => {
    const user = userEvent.setup();
    const scheduled = target(ig, { status: 'SCHEDULED', runAt: '2026-12-20T12:00:00.000Z' });
    const failed = target(fb, { status: 'FAILED', failureMessage: 'Falhou.' });
    const { calls } = mockApi(
      handlers('MANAGER', () => post([scheduled]), {
        [`POST ${base}/posts/${POST_ID}/cancel`]: () =>
          json(post([{ ...scheduled, status: 'CANCELED' }], { status: 'CANCELED' })),
      }),
    );
    const app = renderApp(URL_POST);
    await panel();
    expect(screen.queryByRole('button', { name: 'Apagar' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancelar post' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar post' }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/cancel'))).toBe(true));
    app.unmount();

    // EDITOR: rascunho pode apagar; com destino FAILED, nenhuma ação.
    mockApi(handlers('EDITOR', () => post([target(ig)], { status: 'DRAFT' })));
    const editorDraft = renderApp(URL_POST);
    await panel();
    expect(screen.getByRole('button', { name: 'Apagar' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancelar post' })).not.toBeInTheDocument();
    editorDraft.unmount();

    mockApi(handlers('EDITOR', () => post([failed], { status: 'FAILED' })));
    const editorFailed = renderApp(URL_POST);
    const p = await panel();
    expect(within(p).queryByRole('button')).not.toBeInTheDocument();
    editorFailed.unmount();

    mockApi(
      handlers('VIEWER', () =>
        post([failed, target(ig, { status: 'ON_HOLD', holdReason: 'OVERDUE' })], { status: 'FAILED' }),
      ),
    );
    renderApp(URL_POST);
    const v = await panel();
    expect(within(v).queryByRole('button')).not.toBeInTheDocument();
    expect(within(v).queryByRole('link', { name: 'Reconectar conta' })).not.toBeInTheDocument();
  });

  it('[CMP-07.7] status novo aparece sem recarregar em 15 s; com a aba oculta não consulta', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let current = target(ig, { status: 'SCHEDULED', runAt: '2026-12-20T12:00:00.000Z' });
    const { calls } = mockApi(handlers('MANAGER', () => post([current])));
    renderApp(URL_POST);
    await panel();
    expect(within(item(/Dra\. Alfa/)).getByText('Agendado')).toBeInTheDocument();

    current = { ...current, status: 'PUBLISHED', permalink: 'https://instagram.test/p/9' };
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    await waitFor(() => expect(within(item(/Dra\. Alfa/)).getByText('Publicado')).toBeInTheDocument());

    // Publicado e sem comentário pendente: nada mais muda, a consulta para.
    const before = detailGets(calls);
    await act(() => vi.advanceTimersByTimeAsync(45_000));
    expect(detailGets(calls)).toBe(before);
  });

  it('[CMP-07.7] com a aba oculta não consulta', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const scheduled = target(ig, { status: 'SCHEDULED', runAt: '2026-12-20T12:00:00.000Z' });
    const { calls } = mockApi(handlers('MANAGER', () => post([scheduled])));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    renderApp(URL_POST);
    await panel();
    const before = detailGets(calls);
    await act(() => vi.advanceTimersByTimeAsync(45_000));
    expect(detailGets(calls)).toBe(before);
    visibility.mockRestore();
  });

  it('[CMP-NF3] painel sem violações do axe', async () => {
    mockApi(
      handlers('MANAGER', () =>
        post([
          target(ig, { status: 'FAILED', failureMessage: 'Falhou.', attempts: 2 }),
          target(fb, { status: 'ON_HOLD', holdReason: 'OVERDUE', runAt: '2026-12-10T12:00:00.000Z' }),
        ]),
      ),
    );
    renderApp(URL_POST);
    const p = await panel();
    const { violations } = await axe(p, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations).toEqual([]);
  });
});
