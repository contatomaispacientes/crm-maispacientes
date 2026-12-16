import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import type { LocationRole, PostDetail, PostTargetView, SocialAccountDto } from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const toastSuccess = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: toastSuccess } }));

const base = `/locations/${LOCATION_A}`;
const POST_ID = '77777777-7777-4777-8777-777777777777';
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

const target = (acc: SocialAccountDto): PostTargetView => ({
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
});

const post = (over: Partial<PostDetail> = {}): PostDetail => ({
  id: POST_ID,
  status: 'DRAFT',
  scheduledAt: null,
  // 09:00 em São Paulo.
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

type Handlers = Record<string, (req: MockRequest) => Response | Promise<Response>>;

function handlers(role: LocationRole = 'MANAGER', extra: Handlers = {}): Handlers {
  return {
    [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', role)),
    [`GET ${base}/social-accounts`]: () => json([ig, fb]),
    [`GET ${base}/integration-status`]: () =>
      json({ counts: { ACTIVE: 2, NEEDS_REAUTH: 0, DISCONNECTED: 0 }, actionRequired: [] }),
    [`GET ${base}/posts/${POST_ID}`]: () => json(post()),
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
    [`GET ${base}/posts/conflicts`]: () => json([]),
    ...extra,
  };
}

const abrirAgendar = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: 'Agendar' }));
  return screen.findByRole('dialog', { name: 'Agendar' });
};

beforeEach(() => {
  // 14/12/2026 12:00 em São Paulo.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
  toastSuccess.mockReset();
  signIn('MEMBER');
});
afterEach(() => vi.useRealTimers());

describe('composer: agendar e publicar agora', () => {
  it('[CMP-06.1] EDITOR não vê "Agendar" nem "Publicar agora"; MANAGER vê', async () => {
    mockApi(handlers('EDITOR'));
    const { unmount } = renderApp(URL_POST);
    expect(await screen.findByRole('button', { name: 'Salvar rascunho' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Agendar|Publicar agora/ })).not.toBeInTheDocument();
    unmount();

    mockApi(handlers('MANAGER'));
    renderApp(URL_POST);
    expect(await screen.findByRole('button', { name: 'Agendar' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Publicar agora' })).toBeEnabled();
  });

  it('[CMP-06.2] [CMP-06.3] hora em 24 h aceita 09:07 e sugere 09:05/09:10; fuso visível; dias fora da janela desabilitados', async () => {
    const user = userEvent.setup();
    mockApi(handlers());
    renderApp(URL_POST);
    const dialog = await abrirAgendar(user);

    const hora = within(dialog).getByLabelText('Hora (24 h)');
    expect(hora).toHaveValue('09:00');
    expect(within(dialog).getByText(/Horários em America\/Sao_Paulo/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/AM|PM/)).not.toBeInTheDocument();

    await user.clear(hora);
    await user.type(hora, '09:07');
    expect(within(dialog).getByRole('button', { name: '09:05' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '09:10' })).toBeInTheDocument();
    expect(within(dialog).getByText('Domingo, 20/12/2026 às 09:07')).toBeInTheDocument();

    expect(within(dialog).getByRole('button', { name: /13\/12\/2026/ })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: /14\/12\/2026/ })).toBeEnabled();
    for (let i = 0; i < 12; i += 1)
      await user.click(within(dialog).getByRole('button', { name: 'Próximo mês' }));
    expect(within(dialog).getByRole('button', { name: /14\/12\/2027/ })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: /15\/12\/2027/ })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Próximo mês' })).toBeDisabled();
  });

  it('[CMP-06.3] horário passado de hoje é recusado sem chamar a API', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(handlers());
    renderApp(URL_POST);
    const dialog = await abrirAgendar(user);

    await user.click(within(dialog).getByRole('button', { name: /14\/12\/2026/ }));
    const hora = within(dialog).getByLabelText('Hora (24 h)');
    await user.clear(hora);
    await user.type(hora, '11:00');
    await user.click(within(dialog).getByRole('button', { name: /^Agendar$/ }));

    expect(within(dialog).getByRole('alert')).toHaveTextContent('Escolha um horário no futuro.');
    expect(calls.some((call) => call.path.endsWith('/schedule'))).toBe(false);
  });

  it('[CMP-02.5] [CMP-06.6] conflito avisa sem bloquear; sucesso volta ao calendário no dia do post', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers('MANAGER', {
        [`GET ${base}/posts/conflicts`]: () =>
          json([
            {
              postId: '99999999-9999-4999-8999-999999999999',
              accountId: ig.id,
              at: '2026-12-20T12:30:00.000Z',
              captionPreview: 'Outro post',
            },
          ]),
        [`POST ${base}/posts/${POST_ID}/schedule`]: () =>
          json(post({ status: 'SCHEDULED', scheduledAt: '2026-12-20T12:00:00.000Z' })),
      }),
    );
    const { router } = renderApp(URL_POST);
    const dialog = await abrirAgendar(user);

    expect(await within(dialog).findByText(/Dra\. Alfa às 09:30: Outro post/)).toBeInTheDocument();
    const conflito = calls.find((call) => call.path.endsWith('/posts/conflicts'));
    expect(conflito?.query.get('excludePostId')).toBe(POST_ID);

    await user.click(within(dialog).getByRole('button', { name: /^Agendar$/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/calendario`));
    expect(router.state.location.search).toBe('?data=2026-12-20');
    expect(calls.find((call) => call.path.endsWith('/schedule'))?.body).toEqual({
      at: '2026-12-20T12:00:00.000Z',
    });
    expect(toastSuccess).toHaveBeenCalledWith('Post agendado.');
  });

  it('[CMP-06.4] [CMP-06.5] publicar agora confirma com as contas; ACCOUNT_NOT_ACTIVE lista as contas e "Reconectar"', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers('MANAGER', {
        [`POST ${base}/posts/${POST_ID}/schedule`]: () =>
          apiError(409, 'ACCOUNT_NOT_ACTIVE', 'Erro', {
            accounts: [{ accountId: fb.id, name: 'Página Alfa', status: 'NEEDS_REAUTH' }],
          }),
      }),
    );
    renderApp(URL_POST);

    await user.click(await screen.findByRole('button', { name: 'Publicar agora' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Publicar agora?' });
    const contas = within(dialog).getByRole('list', { name: 'Contas de destino' });
    expect(within(contas).getByText(/Dra\. Alfa/)).toBeInTheDocument();
    expect(within(contas).getByText(/Página Alfa/)).toBeInTheDocument();
    expect(calls.some((call) => call.path.endsWith('/schedule'))).toBe(false);

    await user.click(within(dialog).getByRole('button', { name: 'Publicar agora' }));
    const alerta = await within(dialog).findByRole('alert');
    expect(alerta).toHaveTextContent('Página Alfa');
    expect(within(alerta).getByRole('link', { name: 'Reconectar' })).toHaveAttribute(
      'href',
      `/l/${LOCATION_A}/contas`,
    );
    expect(calls.find((call) => call.path.endsWith('/schedule'))?.body).toEqual({ now: true });
  });

  it('[CMP-06.6] com alterações, salva o post antes de abrir o modal', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers('MANAGER', {
        [`PATCH ${base}/posts/${POST_ID}`]: () => json(post({ version: 4, caption: 'Legenda nova' })),
      }),
    );
    renderApp(URL_POST);
    const legenda = await screen.findByRole('textbox', { name: 'Legenda' });
    await user.clear(legenda);
    await user.type(legenda, 'Legenda nova');

    const dialog = await abrirAgendar(user);
    expect(dialog).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'PATCH')?.body).toMatchObject({ caption: 'Legenda nova' });
  });

  it('[CMP-06.2] modal de agendar sem violações do axe', async () => {
    const user = userEvent.setup();
    mockApi(handlers());
    renderApp(URL_POST);
    const dialog = await abrirAgendar(user);
    const { violations } = await axe(dialog, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations).toEqual([]);
  });
});
