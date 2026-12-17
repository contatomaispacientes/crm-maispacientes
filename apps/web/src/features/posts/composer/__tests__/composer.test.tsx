import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import type {
  AssetDto,
  LocationRole,
  PostDetail,
  PostTargetView,
  SocialAccountDto,
} from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const toastSuccess = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: toastSuccess } }));

const base = `/locations/${LOCATION_A}`;
const POST_ID = '77777777-7777-4777-8777-777777777777';
const NEW_ID = '88888888-8888-4888-8888-888888888888';
const URL_NOVO = `/l/${LOCATION_A}/posts/novo`;
const URL_POST = `/l/${LOCATION_A}/posts/${POST_ID}`;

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
  canComment: false,
});
const tt = account({
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  platform: 'TIKTOK',
  type: 'TIKTOK_PROFILE',
  authProvider: 'TIKTOK',
  name: 'Alfa no TikTok',
  status: 'NEEDS_REAUTH',
  statusReason: 'TOKEN_REVOKED',
  statusReasonLabel: 'O acesso foi removido na rede',
  needsAttention: true,
  canComment: false,
});
const yt = account({
  id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  platform: 'YOUTUBE',
  type: 'YOUTUBE_CHANNEL',
  authProvider: 'GOOGLE',
  name: 'Canal Alfa',
  username: null,
  canComment: false,
});
const old = account({
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  platform: 'FACEBOOK',
  type: 'FACEBOOK_PAGE',
  authProvider: 'META_FACEBOOK',
  name: 'Página antiga',
  username: null,
  status: 'DISCONNECTED',
});
const ACCOUNTS = [ig, fb, tt, yt, old];

const asset = (id: string, over: Partial<AssetDto> = {}): AssetDto => ({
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
  ...over,
});
const img1 = asset('f1111111-1111-4111-8111-111111111111', { fileName: 'capa.jpg' });
const img2 = asset('f2222222-2222-4222-8222-222222222222', { fileName: 'verso.jpg' });
const vid = asset('f3333333-3333-4333-8333-333333333333', {
  kind: 'VIDEO',
  fileName: 'video.mp4',
  mime: 'video/mp4',
  width: 1080,
  height: 1920,
  durationMs: 30_000,
});

const target = (acc: SocialAccountDto, over: Partial<PostTargetView> = {}): PostTargetView => ({
  id: `${acc.id.slice(0, 8)}-0000-4000-8000-000000000000`,
  accountId: acc.id,
  platform: acc.platform,
  accountName: acc.name,
  format: acc.platform === 'FACEBOOK' ? 'PHOTO' : acc.platform === 'INSTAGRAM' ? 'CAROUSEL' : 'VIDEO',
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

function handlers({
  role = 'MANAGER',
  detail = post(),
  extra = {},
}: { role?: LocationRole; detail?: PostDetail | (() => Response); extra?: Handlers } = {}): Handlers {
  return {
    [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', role)),
    [`GET ${base}/social-accounts`]: () => json(ACCOUNTS),
    [`GET ${base}/integration-status`]: () =>
      json({ counts: { ACTIVE: 3, NEEDS_REAUTH: 1, DISCONNECTED: 1 }, actionRequired: [] }),
    [`GET ${base}/posts/${POST_ID}`]: typeof detail === 'function' ? detail : () => json(detail),
    [`GET ${base}/assets/${img1.id}`]: () => json(img1),
    [`GET ${base}/assets/${img2.id}`]: () => json(img2),
    [`GET ${base}/assets/${vid.id}`]: () => json(vid),
    [`GET ${base}/assets`]: () => json({ items: [img1, img2, vid], page: 1, pageSize: 48, total: 3 }),
    ...extra,
  };
}

const legenda = () => screen.findByRole('textbox', { name: 'Legenda' });
/** O `KeyboardSensor` do dnd-kit passa a ouvir as teclas no tick seguinte à ativação. */
const redeTabs = () => screen.getByRole('tablist', { name: 'Redes do post' });
const redeTab = (name: RegExp) => within(redeTabs()).getByRole('tab', { name });
const redePanel = (name: RegExp) =>
  document.getElementById(redeTab(name).getAttribute('aria-controls') ?? '') as HTMLElement;
const tick = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

beforeEach(() => {
  toastSuccess.mockReset();
  signIn('MEMBER');
});

describe('composer: rotas e contas', () => {
  it('[CMP-04.1] o link posts/:postId (e-mail de falha) abre o post no composer', async () => {
    mockApi(handlers());
    renderApp(URL_POST);

    expect(await screen.findByRole('heading', { level: 1, name: 'Editar post' })).toBeInTheDocument();
    expect(await legenda()).toHaveValue('Legenda salva do post');
    const escolhidas = screen.getByRole('list', { name: 'Contas escolhidas' });
    expect(within(escolhidas).getByText('Dra. Alfa')).toBeInTheDocument();
    const midias = screen.getByRole('list', { name: 'Mídias do post, na ordem' });
    expect(within(midias).getAllByRole('listitem')).toHaveLength(2);
    // Dia pretendido no fuso da sub-conta (12:00Z = 09:00 em São Paulo).
    expect(screen.getByLabelText('Dia')).toHaveValue('2026-12-20');
    expect(screen.getByLabelText('Hora (24 h)')).toHaveValue('09:00');
  });

  it('[CMP-04.2] conta NEEDS_REAUTH aparece com o aviso e "Reconectar"; desconectada só se já é destino', async () => {
    const user = userEvent.setup();
    mockApi(handlers({ detail: post({ targets: [target(ig), target(tt), target(old)] }) }));
    renderApp(URL_POST);

    const escolhidas = await screen.findByRole('list', { name: 'Contas escolhidas' });
    const tiktok = within(escolhidas).getByText('Alfa no TikTok').closest('li') as HTMLElement;
    expect(within(tiktok).getByText('O acesso foi removido na rede')).toBeInTheDocument();
    expect(within(tiktok).getByRole('link', { name: 'Reconectar Alfa no TikTok' })).toHaveAttribute(
      'href',
      `/l/${LOCATION_A}/contas`,
    );
    const antiga = within(escolhidas).getByText('Página antiga').closest('li') as HTMLElement;
    expect(within(antiga).getByText('Desconectada')).toBeInTheDocument();

    // A desconectada já é destino: aparece na lista do combobox.
    await user.click(screen.getByRole('button', { name: 'Escolher contas' }));
    expect(await screen.findByRole('option', { name: /Página antiga/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Alfa no TikTok.*Precisa reconectar/ })).toBeInTheDocument();
  });

  it('[CMP-04.2] post novo: busca, "Selecionar todas" e "Limpar"; desconectada não aparece', async () => {
    const user = userEvent.setup();
    mockApi(handlers());
    renderApp(URL_NOVO);

    await user.click(await screen.findByRole('button', { name: 'Escolher contas' }));
    expect(await screen.findByRole('option', { name: /Dra\. Alfa/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Página antiga/ })).not.toBeInTheDocument();

    await user.type(screen.getByPlaceholderText('Buscar conta'), 'canal');
    // Só as opções da lista de contas (o campo "Categoria" também tem opções).
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option', { name: /Canal Alfa/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Selecionar todas' }));
    const escolhidas = screen.getByRole('list', { name: 'Contas escolhidas' });
    expect(within(escolhidas).getAllByRole('listitem')).toHaveLength(4);

    await user.click(screen.getByRole('button', { name: 'Limpar' }));
    expect(screen.getByText('Nenhuma conta escolhida.')).toBeInTheDocument();
  });

  it('[CMP-06.1] VIEWER vê o post só para leitura; EDITOR salva rascunho', async () => {
    mockApi(handlers({ role: 'VIEWER' }));
    const { unmount } = renderApp(URL_POST);

    expect(await screen.findByText('Você tem acesso só de leitura.')).toBeInTheDocument();
    expect(await legenda()).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Salvar rascunho' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Escolher contas' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Da biblioteca' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Agendar|Publicar agora/ })).not.toBeInTheDocument();
    unmount();

    mockApi(handlers({ role: 'EDITOR' }));
    renderApp(URL_POST);
    expect(await screen.findByRole('button', { name: 'Salvar rascunho' })).toBeEnabled();
    expect(await legenda()).toBeEnabled();
  });

  it('[CMP-06.1] VIEWER não abre o composer de post novo', async () => {
    mockApi(handlers({ role: 'VIEWER' }));
    renderApp(URL_NOVO);
    expect(await screen.findByRole('heading', { name: /não encontrada/i })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Legenda' })).not.toBeInTheDocument();
  });
});

describe('composer: legenda, ajustes por rede e validação', () => {
  // Digita 20 caracteres no composer inteiro: ~4 s sozinho, passa de 5 s com a suíte em paralelo.
  it(
    '[CMP-04.5] o contador usa o menor limite entre as redes e, nas abas, o de cada rede',
    { timeout: 15_000 },
    async () => {
      const user = userEvent.setup();
      mockApi(handlers({ detail: post({ targets: [target(ig), target(fb)], caption: 'Olá' }) }));
      renderApp(URL_POST);

      expect(await screen.findByText('3 / 2.200 caracteres · limite do Instagram')).toBeInTheDocument();
      expect(await legenda()).toHaveAccessibleDescription(/2\.200/);

      await user.click(screen.getByRole('switch', { name: 'Personalizar por rede' }));
      await user.click(redeTab(/Facebook/));
      const fbCaption = screen.getByRole('textbox', { name: 'Legenda no Facebook' });
      await user.type(fbCaption, 'Texto só do Facebook');
      expect(screen.getByText('20 / 63.206 caracteres · limite do Facebook')).toBeInTheDocument();

      await user.click(redeTab(/Instagram/));
      // Sem ajuste próprio, a aba conta a legenda-base contra o limite da rede.
      expect(screen.getByRole('textbox', { name: 'Legenda no Instagram' })).toHaveAccessibleDescription(
        /3 \/ 2\.200/,
      );
    },
  );

  it('[CMP-04.3] "Personalizar por rede" abre legenda e opções por rede e pede confirmação ao desligar', async () => {
    const user = userEvent.setup();
    mockApi(handlers({ detail: post({ targets: [target(ig), target(yt)], mediaAssetIds: [vid.id] }) }));
    renderApp(URL_POST);

    const tabs = await screen.findByRole('tablist', { name: 'Redes do post' });
    expect(
      within(tabs)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual([expect.stringContaining('Instagram'), expect.stringContaining('YouTube')]);
    await user.click(redeTab(/YouTube/));
    expect(screen.getByRole('textbox', { name: 'Título do vídeo' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Visibilidade' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Legenda no YouTube' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('switch', { name: 'Personalizar por rede' }));
    await user.type(screen.getByRole('textbox', { name: 'Legenda no YouTube' }), 'Descrição própria');

    await user.click(screen.getByRole('switch', { name: 'Personalizar por rede' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Desligar a personalização?' });
    await user.click(within(confirm).getByRole('button', { name: 'Manter ajustes' }));
    expect(screen.getByRole('textbox', { name: 'Legenda no YouTube' })).toHaveValue('Descrição própria');

    await user.click(screen.getByRole('switch', { name: 'Personalizar por rede' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Descartar ajustes' }),
    );
    expect(screen.queryByRole('textbox', { name: 'Legenda no YouTube' })).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Personalizar por rede' })).not.toBeChecked();
  });

  it('[CMP-04.4] [CMP-04.3] o formato sugerido muda com a mídia escolhida da biblioteca', async () => {
    const user = userEvent.setup();
    mockApi(handlers({ detail: post({ mediaAssetIds: [], targets: [target(ig, { format: 'PHOTO' })] }) }));
    renderApp(URL_POST);

    const formato = await screen.findByRole('combobox', { name: 'Formato no Instagram' });
    expect(within(formato).getByRole('option', { selected: true })).toHaveTextContent(
      'Sugerido pela mídia: Foto',
    );

    await user.click(screen.getByRole('button', { name: 'Da biblioteca' }));
    const dialog = await screen.findByRole('dialog', { name: 'Escolher da biblioteca' });
    await user.click(await within(dialog).findByRole('button', { name: /video\.mp4/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Adicionar (1)' }));

    expect(within(formato).getByRole('option', { selected: true })).toHaveTextContent(
      'Sugerido pela mídia: Reel',
    );
    const midias = screen.getByRole('list', { name: 'Mídias do post, na ordem' });
    expect(within(midias).getByText('video.mp4')).toBeInTheDocument();
  });

  it('[CMP-04.6] os problemas aparecem por destino e no campo enquanto se digita', async () => {
    const user = userEvent.setup();
    mockApi(handlers());
    renderApp(`${URL_NOVO}?conta=${ig.id}`);

    const campo = await legenda();
    await user.click(campo);
    await user.paste(Array.from({ length: 31 }, (_, i) => `#tag${i}`).join(' '));

    await waitFor(() => expect(campo).toHaveAccessibleDescription(/O Instagram aceita até 30 hashtags/));
    const resumo = screen.getByRole('heading', { name: /problemas? para corrigir/ }).closest('section')!;
    expect(within(resumo).getByText(/Dra\. Alfa · Instagram/)).toBeInTheDocument();
    expect(within(resumo).getByText('O Instagram aceita até 30 hashtags')).toBeInTheDocument();
    // Sem mídia, a foto do Instagram também avisa, no campo de mídia.
    expect(screen.getAllByText('Este formato do Instagram leva 1 mídia').length).toBeGreaterThan(0);
  });

  it('[CMP-04.7] os problemas do 422 aparecem no destino e no campo certo', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers({
        detail: post({
          targets: [
            target(ig),
            target(yt, { options: { title: 'Ok', privacy: 'PUBLIC', madeForKids: false } }),
          ],
        }),
        extra: {
          [`PATCH ${base}/posts/${POST_ID}`]: () =>
            apiError(422, 'POST_VALIDATION_FAILED', 'Inválido', {
              targets: [
                {
                  accountId: ig.id,
                  issues: [
                    { code: 'CAPTION_TOO_LONG', field: 'caption', message: 'Legenda recusada pelo servidor' },
                  ],
                },
                {
                  accountId: yt.id,
                  issues: [
                    {
                      code: 'FIELD_INVALID',
                      field: 'options.title',
                      message: 'Título recusado pelo servidor',
                    },
                  ],
                },
              ],
            }),
        },
      }),
    );
    renderApp(URL_POST);

    await user.click(await screen.findByRole('button', { name: 'Salvar rascunho' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(await legenda()).toHaveAccessibleDescription(/Legenda recusada pelo servidor/);
    await user.click(redeTab(/YouTube/));
    expect(within(redePanel(/YouTube/)).getByText('Título recusado pelo servidor')).toBeInTheDocument();
    const resumo = screen.getByRole('heading', { name: /problemas? para corrigir/ }).closest('section')!;
    expect(within(resumo).getByText(/Canal Alfa · YouTube/)).toBeInTheDocument();
  });
});

describe('composer: primeiro comentário', () => {
  it('[CMP-11.1] [CMP-11.2] comentário com o aviso das redes, por rede e acima do limite', async () => {
    const user = userEvent.setup();
    mockApi(handlers({ detail: post({ targets: [target(ig), target(yt)] }) }));
    renderApp(URL_POST);

    const comentario = await screen.findByRole('textbox', { name: 'Primeiro comentário' });
    expect(comentario).toHaveAccessibleDescription(/Só sai no Instagram e no Facebook/);
    await user.click(comentario);
    await user.paste('a'.repeat(2201));
    await waitFor(() =>
      expect(comentario).toHaveAccessibleDescription(
        /O comentário tem 2\.201 caracteres; o Instagram aceita até 2\.200/,
      ),
    );

    await user.click(screen.getByRole('switch', { name: 'Personalizar por rede' }));
    expect(screen.getByRole('textbox', { name: 'Primeiro comentário no Instagram' })).toBeInTheDocument();
    await user.click(redeTab(/YouTube/));
    // O YouTube não publica comentário: a aba não tem o campo.
    expect(screen.queryByRole('textbox', { name: /Primeiro comentário no YouTube/ })).not.toBeInTheDocument();
  });

  it('[CMP-11.5] conta sem permissão para comentar é avisada com "Reconectar"', async () => {
    const user = userEvent.setup();
    mockApi(handlers({ detail: post({ targets: [target(ig), target(fb)] }) }));
    renderApp(URL_POST);

    const comentario = await screen.findByRole('textbox', { name: 'Primeiro comentário' });
    expect(screen.queryByText(/não tem permissão para comentar/)).not.toBeInTheDocument();
    await user.type(comentario, 'Agende sua consulta');

    expect(
      await screen.findByText(/Página Alfa: esta conta não tem permissão para comentar/),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Reconectar Página Alfa para comentar' })).toHaveAttribute(
      'href',
      `/l/${LOCATION_A}/contas`,
    );
    const resumo = screen.getByRole('heading', { name: /problemas? para corrigir/ }).closest('section')!;
    expect(
      within(resumo).getByText('A conta não tem permissão para comentar no Facebook. Reconecte a conta'),
    ).toBeInTheDocument();
  });
});

describe('composer: mídia, rascunho, saída e conflito', () => {
  it('[CMP-04.4] reordena a mídia pelo teclado (espaço pega, seta move, espaço solta)', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers({ extra: { [`PATCH ${base}/posts/${POST_ID}`]: () => json(post({ version: 4 })) } }),
    );
    renderApp(URL_POST);

    const alca = await screen.findByRole('button', { name: 'Mover mídia 1 de 2: capa.jpg' });
    alca.focus();
    await user.keyboard(' ');
    await tick();
    await user.keyboard('{ArrowRight}');
    await tick();
    await user.keyboard(' ');
    await tick();

    const midias = screen.getByRole('list', { name: 'Mídias do post, na ordem' });
    await waitFor(() =>
      expect(
        within(midias)
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual([expect.stringContaining('verso.jpg'), expect.stringContaining('capa.jpg')]),
    );

    await user.click(screen.getByRole('button', { name: 'Salvar rascunho' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    const patch = calls.find((c) => c.method === 'PATCH')!;
    expect((patch.body as { mediaAssetIds: string[]; version: number }).mediaAssetIds).toEqual([
      img2.id,
      img1.id,
    ]);
    expect((patch.body as { version: number }).version).toBe(3);
  });

  it('[CMP-06.1] [CMP-06.7] salva o rascunho com o dia pretendido da URL, um horário para o post', async () => {
    const user = userEvent.setup();
    const created = post({
      id: NEW_ID,
      caption: 'Olá',
      mediaAssetIds: [],
      plannedAt: '2026-12-20T17:30:00.000Z',
    });
    const { calls } = mockApi(
      handlers({
        extra: {
          [`POST ${base}/posts`]: () => json(created, 201),
          [`GET ${base}/posts/${NEW_ID}`]: () => json(created),
        },
      }),
    );
    const { router } = renderApp(`${URL_NOVO}?data=2026-12-20&hora=14:30&conta=${ig.id}`);

    expect(await screen.findByLabelText('Dia')).toHaveValue('2026-12-20');
    expect(screen.getByLabelText('Hora (24 h)')).toHaveValue('14:30');
    await user.type(await legenda(), 'Olá');
    await user.click(screen.getByRole('button', { name: 'Salvar rascunho' }));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/posts/${NEW_ID}`));
    const body = calls.find((c) => c.method === 'POST' && c.path === `${base}/posts`)!.body;
    expect(body).toEqual({
      caption: 'Olá',
      firstComment: null,
      plannedAt: '2026-12-20T17:30:00.000Z',
      mediaAssetIds: [],
      targets: [
        { accountId: ig.id, format: 'PHOTO', captionOverride: null, firstCommentOverride: null, options: {} },
      ],
    });
    expect(toastSuccess).toHaveBeenCalledWith('Rascunho salvo.');
    // Salvo, o post abre sem pedir confirmação de saída.
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('[CMP-04.8] sair com alterações pede confirmação', async () => {
    const user = userEvent.setup();
    mockApi(handlers());
    const { router } = renderApp(`${URL_NOVO}?conta=${ig.id}`);

    await user.type(await legenda(), 'Rascunho em andamento');
    await user.click(screen.getByRole('link', { name: 'Voltar ao calendário' }));

    const dialog = await screen.findByRole('alertdialog', { name: 'Sair sem salvar?' });
    await user.click(within(dialog).getByRole('button', { name: 'Continuar editando' }));
    expect(router.state.location.pathname).toBe(URL_NOVO);
    expect(await legenda()).toHaveValue('Rascunho em andamento');

    await user.click(screen.getByRole('link', { name: 'Voltar ao calendário' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Sair sem salvar' }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/calendario`));
  });

  it('[CMP-04.8] sem alterações, sai sem perguntar', async () => {
    const user = userEvent.setup();
    mockApi(handlers());
    const { router } = renderApp(URL_POST);
    await legenda();
    await user.click(screen.getByRole('link', { name: 'Voltar ao calendário' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/calendario`));
  });

  it('[CMP-04.9] conflito de versão avisa, copia o texto e não o descarta sem a escolha', async () => {
    const user = userEvent.setup();
    let version = 3;
    mockApi(
      handlers({
        detail: () =>
          json(post(version === 3 ? {} : { version: 4, caption: 'Versão salva pela outra pessoa' })),
        extra: {
          [`PATCH ${base}/posts/${POST_ID}`]: () => {
            version = 4;
            return apiError(409, 'POST_VERSION_CONFLICT');
          },
        },
      }),
    );
    renderApp(URL_POST);

    const campo = await legenda();
    await user.type(campo, ' com a minha edição');
    await user.click(screen.getByRole('button', { name: 'Salvar rascunho' }));

    const dialog = await screen.findByRole('dialog', { name: 'Outra pessoa salvou este post' });
    await user.click(within(dialog).getByRole('button', { name: 'Copiar meu texto' }));
    expect(await navigator.clipboard.readText()).toContain('Legenda salva do post com a minha edição');

    await user.click(within(dialog).getByRole('button', { name: 'Fechar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(campo).toHaveValue('Legenda salva do post com a minha edição');

    await user.click(screen.getByRole('button', { name: 'Salvar rascunho' }));
    await user.click(
      within(await screen.findByRole('dialog', { name: 'Outra pessoa salvou este post' })).getByRole(
        'button',
        {
          name: 'Recarregar',
        },
      ),
    );
    await waitFor(async () => expect(await legenda()).toHaveValue('Versão salva pela outra pessoa'));
  });

  it('[CMP-NF2] composer sem violações do axe', async () => {
    mockApi(
      handlers({ detail: post({ targets: [target(ig), target(tt), target(fb)], firstComment: 'Oi' }) }),
    );
    const { container } = renderApp(URL_POST);
    await legenda();
    await screen.findAllByText(/não tem permissão para comentar/);
    const { violations } = await axe(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations).toEqual([]);
  });
});
