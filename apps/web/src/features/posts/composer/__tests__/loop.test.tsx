import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { axe } from 'vitest-axe';
import type {
  BestTimesResponse,
  CalendarItem,
  LocationRole,
  PostDetail,
  PostSummary,
  PostTargetView,
  SocialAccountDto,
} from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';
import { PostCard } from '../../calendar/post-card';
import { ListView } from '../../calendar/list-view';
import { WIDE_QUERY } from '../../previews/preview-layout';

const toastSuccess = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError, success: toastSuccess } }));

const base = `/locations/${LOCATION_A}`;
const POST_ID = '77777777-7777-4777-8777-777777777777';
const SERIES_ID = '55555555-5555-4555-8555-555555555555';
const URL_POST = `/l/${LOCATION_A}/posts/${POST_ID}`;
const IMG = 'f1111111-1111-4111-8111-111111111111';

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
  canComment: false,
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

const post = (over: Partial<PostDetail> = {}): PostDetail => ({
  id: POST_ID,
  status: 'DRAFT',
  scheduledAt: null,
  // Domingo, 20/12/2026 09:00 em São Paulo.
  plannedAt: '2026-12-20T12:00:00.000Z',
  thumbnailAssetId: IMG,
  thumbnail: null,
  mediaCount: 1,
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
  mediaAssetIds: [IMG],
  targets: [target(ig), target(fb)],
  ...over,
});

/** Ocorrência agendada de uma série ativa (terças e quintas às 09:00). */
const occurrence = (over: Partial<PostDetail> = {}): PostDetail =>
  post({
    status: 'SCHEDULED',
    // Terça, 22/12/2026 09:00 em São Paulo.
    scheduledAt: '2026-12-22T12:00:00.000Z',
    plannedAt: '2026-12-22T12:00:00.000Z',
    seriesId: SERIES_ID,
    series: { weekdays: [2, 4], until: null, endedAt: null },
    targets: [
      target(ig, { status: 'SCHEDULED', runAt: '2026-12-22T12:00:00.000Z' }),
      target(fb, { status: 'SCHEDULED', runAt: '2026-12-22T12:00:00.000Z' }),
    ],
    ...over,
  });

const bestTimes: BestTimesResponse = {
  // Ter 15/12 18:00, qui 17/12 12:00 e sáb 19/12 10:00 em São Paulo.
  slots: [
    { at: '2026-12-15T21:00:00.000Z' },
    { at: '2026-12-17T15:00:00.000Z' },
    { at: '2026-12-19T13:00:00.000Z' },
  ],
  accounts: [
    { accountId: ig.id, source: 'HISTORY', postCount: 32 },
    { accountId: fb.id, source: 'DEFAULT', postCount: 4 },
  ],
};

type Handlers = Record<string, (req: MockRequest) => Response | Promise<Response>>;

function handlers(
  detail: PostDetail = post(),
  extra: Handlers = {},
  role: LocationRole = 'MANAGER',
): Handlers {
  return {
    [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', role)),
    [`GET ${base}/social-accounts`]: () => json([ig, fb]),
    [`GET ${base}/integration-status`]: () =>
      json({ counts: { ACTIVE: 2, NEEDS_REAUTH: 0, DISCONNECTED: 0 }, actionRequired: [] }),
    [`GET ${base}/posts/${POST_ID}`]: () => json(detail),
    [`GET ${base}/posts/conflicts`]: () => json([]),
    [`GET ${base}/assets/${IMG}`]: () =>
      json({
        id: IMG,
        kind: 'IMAGE',
        fileName: 'capa.jpg',
        mime: 'image/jpeg',
        sizeBytes: 200_000,
        width: 1080,
        height: 1080,
        durationMs: null,
        status: 'READY',
        publicUrl: `http://media.test/${IMG}`,
        createdBy: 'Ana Souza',
        createdAt: '2026-12-01T12:00:00.000Z',
      }),
    [`GET ${base}/best-times`]: () => json(bestTimes),
    ...extra,
  };
}

const abrirAgendar = async (user: ReturnType<typeof userEvent.setup>, name = 'Agendar') => {
  await user.click(await screen.findByRole('button', { name }));
  return screen.findByRole('dialog', { name });
};

beforeEach(() => {
  // Segunda, 14/12/2026 12:00 em São Paulo.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
  toastSuccess.mockReset();
  toastError.mockReset();
  signIn('MEMBER');
});
afterEach(() => vi.useRealTimers());

describe('melhor horário no modal de agendar', () => {
  it('[LOP-01.3] [LOP-01.5] mostra até 3 chips no fuso da sub-conta; escolher preenche dia e hora sem agendar', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(handlers());
    renderApp(URL_POST);
    const dialog = await abrirAgendar(user);

    const grupo = await within(dialog).findByRole('group', { name: 'Sugestões de horário' });
    const chips = within(grupo).getAllByRole('button');
    expect(chips.map((chip) => chip.textContent)).toEqual([
      'ter, 15/12 · 18:00',
      'qui, 17/12 · 12:00',
      'sáb, 19/12 · 10:00',
    ]);
    const consulta = calls.find((call) => call.path === `${base}/best-times`);
    expect(consulta?.query.get('accountIds')?.split(',').sort()).toEqual([ig.id, fb.id].sort());

    await user.click(within(grupo).getByRole('button', { name: 'qui, 17/12 · 12:00' }));
    expect(within(dialog).getByLabelText('Hora (24 h)')).toHaveValue('12:00');
    expect(within(dialog).getByRole('button', { name: /17\/12\/2026/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(grupo).getByRole('button', { name: 'qui, 17/12 · 12:00' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(dialog).getByText('Quinta-feira, 17/12/2026 às 12:00')).toBeInTheDocument();
    expect(calls.some((call) => call.path.endsWith('/schedule'))).toBe(false);
  });

  it('[LOP-01.4] mostra a base: posts das contas com histórico e "padrão da rede" para as sem', async () => {
    const user = userEvent.setup();
    mockApi(handlers());
    renderApp(URL_POST);
    const dialog = await abrirAgendar(user);
    expect(
      await within(dialog).findByText(
        'Baseado em 32 posts dos últimos 90 dias e no padrão da rede para Página Alfa.',
      ),
    ).toBeInTheDocument();
  });

  it('[LOP-01.4] só com contas sem histórico, a base é "padrão da rede"', async () => {
    const user = userEvent.setup();
    mockApi(
      handlers(post(), {
        [`GET ${base}/best-times`]: () =>
          json({
            ...bestTimes,
            accounts: bestTimes.accounts.map((item) => ({ ...item, source: 'DEFAULT', postCount: 0 })),
          }),
      }),
    );
    renderApp(URL_POST);
    const dialog = await abrirAgendar(user);
    expect(await within(dialog).findByText('Baseado no padrão da rede.')).toBeInTheDocument();
  });

  it('[LOP-01.3] sem sugestão, nada aparece', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers(post(), {
        [`GET ${base}/best-times`]: () => json({ slots: [], accounts: bestTimes.accounts }),
      }),
    );
    renderApp(URL_POST);
    const dialog = await abrirAgendar(user);
    await waitFor(() => expect(calls.some((call) => call.path === `${base}/best-times`)).toBe(true));
    expect(within(dialog).queryByRole('group', { name: 'Sugestões de horário' })).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/Baseado/)).not.toBeInTheDocument();
  });
});

describe('repetir no modal de agendar', () => {
  it('[LOP-02.1] desligada por padrão; o dia do horário fica marcado e travado; resumo da regra', async () => {
    const user = userEvent.setup();
    mockApi(handlers());
    renderApp(URL_POST);
    const dialog = await abrirAgendar(user);

    const repetir = within(dialog).getByRole('checkbox', { name: 'Repetir' });
    expect(repetir).not.toBeChecked();
    expect(within(dialog).queryByRole('group', { name: 'Dias da semana' })).not.toBeInTheDocument();

    await user.click(repetir);
    const dias = within(dialog).getByRole('group', { name: 'Dias da semana' });
    // 20/12/2026 é domingo.
    const domingo = within(dias).getByRole('button', { name: 'domingo' });
    expect(domingo).toHaveAttribute('aria-pressed', 'true');
    expect(domingo).toBeDisabled();
    expect(within(dias).getByRole('button', { name: 'terça' })).toHaveAttribute('aria-pressed', 'false');

    await user.click(within(dias).getByRole('button', { name: 'terça' }));
    await user.click(within(dias).getByRole('button', { name: 'quinta' }));
    expect(within(dias).getByRole('button', { name: 'terça' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(dialog).getByText('Toda terça, quinta e domingo às 09:00')).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText(/^Até/), '2027-03-31');
    expect(
      within(dialog).getByText('Toda terça, quinta e domingo às 09:00, até 31/03/2027'),
    ).toBeInTheDocument();

    // Outro dia: a terça (22/12) passa a ser o dia travado.
    await user.click(within(dialog).getByRole('button', { name: /22\/12\/2026/ }));
    expect(within(dias).getByRole('button', { name: 'terça' })).toBeDisabled();
    expect(within(dias).getByRole('button', { name: 'domingo' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('[LOP-02.1] agendar com "Repetir" envia a regra junto do horário', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers(post(), {
        [`POST ${base}/posts/${POST_ID}/schedule`]: () =>
          json(
            occurrence({
              scheduledAt: '2026-12-20T12:00:00.000Z',
              series: { weekdays: [3, 7], until: null, endedAt: null },
            }),
          ),
        [`GET ${base}/posts/calendar`]: () =>
          json({ timezone: 'America/Sao_Paulo', items: [], truncated: false, days: [] }),
      }),
    );
    const { router } = renderApp(URL_POST);
    const dialog = await abrirAgendar(user);

    await user.click(within(dialog).getByRole('checkbox', { name: 'Repetir' }));
    await user.click(within(dialog).getByRole('button', { name: 'quarta' }));
    await user.click(within(dialog).getByRole('button', { name: /^Agendar$/ }));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/calendario`));
    expect(calls.find((call) => call.path.endsWith('/schedule'))?.body).toEqual({
      at: '2026-12-20T12:00:00.000Z',
      repeat: { weekdays: [3, 7], until: null },
    });
    expect(toastSuccess).toHaveBeenCalledWith('Post agendado com repetição.');
  });

  it('[LOP-02.1] data final antes do primeiro horário mostra o erro e não agenda', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(handlers());
    renderApp(URL_POST);
    const dialog = await abrirAgendar(user);

    await user.click(within(dialog).getByRole('checkbox', { name: 'Repetir' }));
    await user.type(within(dialog).getByLabelText(/^Até/), '2026-12-18');
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'A data final precisa ser no dia do primeiro horário ou depois',
    );
    await user.click(within(dialog).getByRole('button', { name: /^Agendar$/ }));
    expect(calls.some((call) => call.path.endsWith('/schedule'))).toBe(false);
  });

  it('[LOP-02.1] "Publicar agora" mostra "Repetir" desabilitada', async () => {
    const user = userEvent.setup();
    mockApi(handlers());
    renderApp(URL_POST);
    await user.click(await screen.findByRole('button', { name: 'Publicar agora' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Publicar agora?' });
    const repetir = within(dialog).getByRole('checkbox', { name: 'Repetir' });
    expect(repetir).toBeDisabled();
    expect(repetir).not.toBeChecked();
  });

  it('[LOP-02.1] ocorrência de série não oferece "Repetir" ao reagendar', async () => {
    const user = userEvent.setup();
    mockApi(handlers(occurrence()));
    renderApp(URL_POST);
    const dialog = await abrirAgendar(user, 'Reagendar');
    expect(within(dialog).queryByRole('checkbox', { name: 'Repetir' })).not.toBeInTheDocument();
  });

  it('[LOP-02.1] cruzar 1280 px com o modal aberto mantém dia, hora e "Repetir"', async () => {
    // matchMedia controlável: só a consulta do composer muda; avisa quem assinou, como o navegador.
    let wide = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() {
        return query === WIDE_QUERY && wide;
      },
      media: query,
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    }));
    const setWide = (value: boolean) =>
      act(() => {
        wide = value;
        listeners.forEach((fn) => fn());
      });

    const user = userEvent.setup();
    mockApi(handlers());
    renderApp(URL_POST);
    expect(await screen.findByRole('tab', { name: 'Editar' })).toBeInTheDocument();
    const dialog = await abrirAgendar(user);

    await user.click(within(dialog).getByRole('button', { name: /22\/12\/2026/ }));
    const hora = within(dialog).getByLabelText('Hora (24 h)');
    await user.clear(hora);
    await user.type(hora, '10:30');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Repetir' }));
    await user.click(within(dialog).getByRole('button', { name: 'quinta' }));
    const resumo = 'Toda terça e quinta às 10:30';
    expect(within(dialog).getByText(resumo)).toBeInTheDocument();

    const confere = () => {
      const aberto = screen.getByRole('dialog', { name: 'Agendar' });
      expect(aberto).toBe(dialog);
      expect(within(aberto).getByLabelText('Hora (24 h)')).toHaveValue('10:30');
      expect(within(aberto).getByRole('checkbox', { name: 'Repetir' })).toBeChecked();
      expect(within(aberto).getByText(resumo)).toBeInTheDocument();
    };

    // Com o modal aberto o resto da página fica aria-hidden: as consultas do layout não filtram por isso.
    setWide(true);
    expect(screen.queryByRole('tablist', { name: 'Composer', hidden: true })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Pré-visualização')).toBeInTheDocument();
    confere();

    setWide(false);
    expect(screen.getByRole('tablist', { name: 'Composer', hidden: true })).toBeInTheDocument();
    confere();
  });

  it('[LOP-01.3] [LOP-02.1] modal com sugestões e "Repetir" sem violações do axe', async () => {
    const user = userEvent.setup();
    mockApi(handlers());
    renderApp(URL_POST);
    const dialog = await abrirAgendar(user);
    await within(dialog).findByRole('group', { name: 'Sugestões de horário' });
    await user.click(within(dialog).getByRole('checkbox', { name: 'Repetir' }));
    const { violations } = await axe(dialog, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations).toEqual([]);
  });
});

describe('editar e encerrar uma série', () => {
  const editarLegenda = async (user: ReturnType<typeof userEvent.setup>) => {
    const legenda = await screen.findByRole('textbox', { name: 'Legenda' });
    await user.clear(legenda);
    await user.type(legenda, 'Legenda nova');
    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }));
    return screen.findByRole('alertdialog', { name: 'Salvar post recorrente' });
  };

  it('[LOP-03.1] "Só esta" salva apenas a ocorrência', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers(occurrence(), {
        [`PATCH ${base}/posts/${POST_ID}`]: () => json(occurrence({ version: 4, caption: 'Legenda nova' })),
      }),
    );
    renderApp(URL_POST);
    const escolha = await editarLegenda(user);
    await user.click(within(escolha).getByRole('button', { name: 'Só esta' }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('Alterações salvas.'));
    expect(calls.find((call) => call.method === 'PATCH')?.body).toMatchObject({ caption: 'Legenda nova' });
    expect(calls.some((call) => call.path.includes('/series/'))).toBe(false);
  });

  it('[LOP-03.2] "Esta e as próximas" salva o post e depois passa o conteúdo à série', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers(occurrence(), {
        [`PATCH ${base}/posts/${POST_ID}`]: () => json(occurrence({ version: 4, caption: 'Legenda nova' })),
        [`PUT ${base}/series/${SERIES_ID}`]: () => json({ ok: true }),
      }),
    );
    renderApp(URL_POST);
    const escolha = await editarLegenda(user);
    await user.click(within(escolha).getByRole('button', { name: 'Esta e as próximas' }));

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith('Alterações salvas nesta e nas próximas ocorrências.'),
    );
    const patch = calls.findIndex((call) => call.method === 'PATCH');
    const put = calls.findIndex((call) => call.method === 'PUT');
    expect(patch).toBeGreaterThanOrEqual(0);
    expect(put).toBeGreaterThan(patch);
    expect(calls[put]?.path).toBe(`${base}/series/${SERIES_ID}`);
    expect(calls[put]?.body).toEqual({ fromPostId: POST_ID });
  });

  it('[LOP-03.2] falha na série avisa que só a ocorrência foi salva', async () => {
    const user = userEvent.setup();
    mockApi(
      handlers(occurrence(), {
        [`PATCH ${base}/posts/${POST_ID}`]: () => json(occurrence({ version: 4, caption: 'Legenda nova' })),
        [`PUT ${base}/series/${SERIES_ID}`]: () => apiError(404, 'SERIES_NOT_FOUND'),
      }),
    );
    renderApp(URL_POST);
    const escolha = await editarLegenda(user);
    await user.click(within(escolha).getByRole('button', { name: 'Esta e as próximas' }));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        'Esta ocorrência foi salva, mas as próximas não mudaram. Não encontramos esta repetição. Ela pode ter sido encerrada.',
      ),
    );
  });

  it('[LOP-03.1] post fora de série (ou série encerrada) salva direto, sem a escolha', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers(
        occurrence({
          series: { weekdays: [2, 4], until: '2026-12-22', endedAt: '2026-12-13T12:00:00.000Z' },
        }),
        {
          [`PATCH ${base}/posts/${POST_ID}`]: () => json(occurrence({ version: 4 })),
        },
      ),
    );
    renderApp(URL_POST);
    const legenda = await screen.findByRole('textbox', { name: 'Legenda' });
    await user.type(legenda, '!');
    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    expect(screen.queryByRole('alertdialog', { name: 'Salvar post recorrente' })).not.toBeInTheDocument();
  });

  it('[LOP-03.3] "Encerrar repetição a partir daqui" confirma e chama o fim da série', async () => {
    const user = userEvent.setup();
    let current = occurrence();
    const { calls } = mockApi(
      handlers(occurrence(), {
        [`GET ${base}/posts/${POST_ID}`]: () => json(current),
        [`POST ${base}/series/${SERIES_ID}/end`]: () => {
          current = occurrence({
            series: { weekdays: [2, 4], until: '2026-12-22', endedAt: '2026-12-14T15:00:00.000Z' },
          });
          return json({ ok: true });
        },
      }),
    );
    renderApp(URL_POST);

    await user.click(await screen.findByRole('button', { name: 'Encerrar repetição a partir daqui' }));
    const confirmar = await screen.findByRole('alertdialog', { name: 'Encerrar a repetição?' });
    expect(calls.some((call) => call.path.endsWith('/end'))).toBe(false);
    await user.click(within(confirmar).getByRole('button', { name: 'Encerrar repetição' }));

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(
        'Repetição encerrada. As próximas ocorrências foram apagadas.',
      ),
    );
    expect(calls.find((call) => call.path.endsWith('/end'))?.body).toEqual({ fromPostId: POST_ID });
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Encerrar repetição a partir daqui' }),
      ).not.toBeInTheDocument(),
    );
  });

  it('[LOP-03.3] EDITOR não vê "Encerrar repetição"', async () => {
    mockApi(handlers(occurrence(), {}, 'EDITOR'));
    renderApp(URL_POST);
    expect(await screen.findByRole('heading', { name: 'Destinos do post' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Encerrar repetição/ })).not.toBeInTheDocument();
  });
});

describe('ícone de post recorrente', () => {
  const calendarItem = (over: Partial<CalendarItem> = {}): CalendarItem => ({
    seriesId: null,
    queueId: null,
    approvalStatus: 'NONE',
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
  const names = new Map<string, { name: string }>();

  it('[LOP-02.6] cartão do calendário marca o post de série', () => {
    const { unmount } = render(
      <MemoryRouter>
        <PostCard
          item={calendarItem({ seriesId: SERIES_ID })}
          timeZone="America/Sao_Paulo"
          accounts={names}
          href="/x"
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole('img', { name: 'Post recorrente' })).toBeInTheDocument();
    unmount();

    render(
      <MemoryRouter>
        <PostCard
          item={calendarItem({ seriesId: null })}
          timeZone="America/Sao_Paulo"
          accounts={names}
          href="/x"
        />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('img', { name: 'Post recorrente' })).not.toBeInTheDocument();
  });

  it('[LOP-02.6] lista marca o post de série', () => {
    render(
      <ListView
        posts={[
          summary({ seriesId: SERIES_ID }),
          summary({ id: 'outro', seriesId: null, captionPreview: 'Avulso' }),
        ]}
        timeZone="America/Sao_Paulo"
        accounts={names}
      />,
    );
    expect(screen.getAllByRole('img', { name: 'Post recorrente' })).toHaveLength(1);
  });
});
