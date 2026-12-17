import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  CategoryItem,
  LocationRole,
  PostDetail,
  PostTargetView,
  SocialAccountDto,
  TagItem,
} from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const base = `/locations/${LOCATION_A}`;
const POST_ID = '77777777-7777-4777-8777-777777777777';
const NEW_ID = '88888888-8888-4888-8888-888888888888';
const QUEUE_ID = '55555555-5555-4555-8555-555555555555';
const ITEM_ID = '66666666-6666-4666-8666-666666666666';
const CAT_DICA = 'c0000000-0000-4000-8000-000000000001';
const CAT_INST = 'c0000000-0000-4000-8000-000000000002';
const CAT_OLD = 'c0000000-0000-4000-8000-000000000003';
const TAG_CARDIO = 'd0000000-0000-4000-8000-000000000001';
const TAG_NEW = 'd0000000-0000-4000-8000-000000000002';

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

const categories: CategoryItem[] = [
  { id: CAT_DICA, name: 'Dica de saúde', color: 'GREEN', archived: false, postCount: 3 },
  { id: CAT_INST, name: 'Institucional', color: 'BLUE', archived: false, postCount: 1 },
  { id: CAT_OLD, name: 'Campanha antiga', color: 'RED', archived: true, postCount: 2 },
];
const tags: TagItem[] = [{ id: TAG_CARDIO, name: 'Cardiologia', postCount: 2 }];

const target = (over: Partial<PostTargetView> = {}): PostTargetView => ({
  id: 'aaaaaaaa-0000-4000-8000-000000000000',
  accountId: ig.id,
  platform: 'INSTAGRAM',
  accountName: ig.name,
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
  version: 3,
  caption: 'Legenda salva',
  firstComment: null,
  mediaAssetIds: [],
  targets: [target()],
  labels: { category: null, tags: [] },
  origin: 'COMPOSER',
  ...over,
});

const published = post({
  status: 'PUBLISHED',
  scheduledAt: '2026-12-10T12:00:00.000Z',
  targets: [target({ status: 'PUBLISHED', publishedAt: '2026-12-10T12:00:05.000Z' })],
  labels: {
    category: { id: CAT_OLD, name: 'Campanha antiga', color: 'RED' },
    tags: [{ id: TAG_CARDIO, name: 'Cardiologia' }],
  },
});

type Handler = (req: MockRequest) => Response | Promise<Response>;

function setup({
  role = 'MANAGER',
  extra = {},
}: { role?: LocationRole; extra?: Record<string, Handler> } = {}) {
  signIn('MEMBER');
  return mockApi({
    [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', role)),
    [`GET ${base}/social-accounts`]: () => json([ig]),
    [`GET ${base}/integration-status`]: () =>
      json({ counts: { ACTIVE: 1, NEEDS_REAUTH: 0, DISCONNECTED: 0 }, actionRequired: [] }),
    [`GET ${base}/categories`]: () => json({ items: categories }),
    [`GET ${base}/tags`]: () => json({ items: tags }),
    [`GET ${base}/posts/${POST_ID}`]: () => json(published),
    ...extra,
  });
}

const categoria = () => screen.findByRole('combobox', { name: 'Categoria' });
const tagsField = () => screen.getByRole('combobox', { name: 'Tags' });
const chosenTags = () =>
  within(screen.getByRole('list', { name: 'Tags escolhidas' }))
    .getAllByRole('listitem')
    .map((item) => item.textContent);

beforeEach(() => {
  toast.error.mockReset();
  toast.success.mockReset();
});

describe('composer: categoria e tags (CAT-03.1)', () => {
  it('[CAT-03.1][CAT-02.1] post novo nasce com a categoria e as tags; a existente é reaproveitada e a nova, criada', async () => {
    const user = userEvent.setup();
    const created = post({ id: NEW_ID });
    const { calls } = setup({
      extra: {
        [`POST ${base}/tags/resolve`]: () => json({ tags: [{ id: TAG_NEW, name: 'pediatria' }] }),
        [`POST ${base}/posts`]: () => json(created, 201),
        [`GET ${base}/posts/${NEW_ID}`]: () => json(created),
      },
    });
    renderApp(`/l/${LOCATION_A}/posts/novo?conta=${ig.id}`);

    const select = await categoria();
    // A arquivada não é escolha (CAT-01.2).
    await waitFor(() =>
      expect(
        within(select)
          .getAllByRole('option')
          .map((option) => option.textContent),
      ).toEqual(['Sem categoria', 'Dica de saúde', 'Institucional', '+ Nova categoria…']),
    );
    await user.selectOptions(select, 'Dica de saúde');

    await user.type(tagsField(), 'cardiologia{Enter}');
    await user.type(tagsField(), '#pediatria,');
    await waitFor(() => expect(chosenTags()).toEqual(['Cardiologia', 'pediatria']));
    // Só a tag que não existia vai para o `resolve`.
    expect(calls.filter((c) => c.path === `${base}/tags/resolve`).map((c) => c.body)).toEqual([
      { names: ['pediatria'] },
    ]);

    await user.click(screen.getByRole('button', { name: 'Salvar rascunho' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path === `${base}/posts`)).toBe(true),
    );
    const body = calls.find((c) => c.method === 'POST' && c.path === `${base}/posts`)!.body;
    expect(body).toMatchObject({ categoryId: CAT_DICA, tagIds: [TAG_CARDIO, TAG_NEW] });
    // Nada vai para a rota de labels antes de o post existir.
    expect(calls.some((c) => c.path.endsWith('/labels'))).toBe(false);
  });

  it('[CAT-03.1] "Nova categoria" na própria lista cria e já escolhe a categoria', async () => {
    const user = userEvent.setup();
    const NEW_CAT = 'c0000000-0000-4000-8000-000000000009';
    const { calls } = setup({
      extra: {
        [`POST ${base}/categories`]: () =>
          json({ id: NEW_CAT, name: 'Depoimento', color: 'PURPLE', archived: false, postCount: 0 }, 201),
      },
    });
    renderApp(`/l/${LOCATION_A}/posts/novo?conta=${ig.id}`);

    const select = await categoria();
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(4));
    await user.selectOptions(select, '+ Nova categoria…');
    const dialog = screen.getByRole('dialog', { name: 'Nova categoria' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Nome' }), 'Depoimento');
    await user.click(within(dialog).getByRole('radio', { name: 'Roxo' }));
    await user.click(within(dialog).getByRole('button', { name: 'Criar categoria' }));

    await waitFor(() => expect(select).toHaveValue(NEW_CAT));
    expect(calls.find((c) => c.path === `${base}/categories` && c.method === 'POST')?.body).toEqual({
      name: 'Depoimento',
      color: 'PURPLE',
    });
  });

  it('[CAT-03.1][CAT-03.2] post publicado: mudar categoria e tags salva na hora pela rota de labels, sem o "Salvar"', async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      role: 'EDITOR',
      extra: { [`PUT ${base}/posts/${POST_ID}/labels`]: (req) => json(req.body) },
    });
    renderApp(`/l/${LOCATION_A}/posts/${POST_ID}`);

    const select = await categoria();
    // O post publicado fica só para leitura, mas a marcação continua editável.
    expect(
      await screen.findByText('Parte do post já saiu para publicação. Ele fica só para leitura.'),
    ).toBeInTheDocument();
    expect(select).toBeEnabled();
    // A categoria arquivada que o post já tem aparece marcada como arquivada.
    expect(select).toHaveDisplayValue('Campanha antiga (arquivada)');

    await within(select).findByRole('option', { name: 'Institucional' });
    await user.selectOptions(select, 'Institucional');
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([
        { categoryId: CAT_INST, tagIds: [TAG_CARDIO] },
      ]),
    );
    expect(await screen.findByText('Categoria e tags salvas.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Remover a tag Cardiologia' }));
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'PUT').at(-1)?.body).toEqual({
        categoryId: CAT_INST,
        tagIds: [],
      }),
    );
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('[CAT-03.1] erro ao salvar a marcação avisa em toast e volta ao valor anterior', async () => {
    const user = userEvent.setup();
    setup({
      extra: { [`PUT ${base}/posts/${POST_ID}/labels`]: () => apiError(422, 'CATEGORY_ARCHIVED') },
    });
    renderApp(`/l/${LOCATION_A}/posts/${POST_ID}`);

    const select = await categoria();
    await waitFor(() => expect(select).toHaveDisplayValue('Campanha antiga (arquivada)'));
    await within(select).findByRole('option', { name: 'Dica de saúde' });
    await user.selectOptions(select, 'Dica de saúde');

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'A categoria e as tags não foram salvas. Esta categoria está arquivada. Desarquive-a para usar em posts.',
      ),
    );
    expect(select).toHaveDisplayValue('Campanha antiga (arquivada)');
  });

  it('[CAT-03.1] VIEWER vê a marcação sem poder mudar', async () => {
    setup({ role: 'VIEWER' });
    renderApp(`/l/${LOCATION_A}/posts/${POST_ID}`);
    expect(await categoria()).toBeDisabled();
    expect(tagsField()).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Remover a tag Cardiologia' })).not.toBeInTheDocument();
  });

  it('[CAT-03.1][CAT-03.3] item da fila: a marcação salva pela rota de labels do item', async () => {
    const user = userEvent.setup();
    const template = post({ id: ITEM_ID, labels: { category: null, tags: [] } });
    const { calls } = setup({
      extra: {
        [`GET ${base}/queues/${QUEUE_ID}/items/${ITEM_ID}`]: () => json(template),
        [`PUT ${base}/queues/${QUEUE_ID}/items/${ITEM_ID}/labels`]: (req) => json(req.body),
      },
    });
    renderApp(`/l/${LOCATION_A}/filas/${QUEUE_ID}/itens/${ITEM_ID}`);

    const select = await categoria();
    await within(select).findByRole('option', { name: 'Dica de saúde' });
    await user.selectOptions(select, 'Dica de saúde');
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'PUT').map((c) => [c.path, c.body])).toEqual([
        [`${base}/queues/${QUEUE_ID}/items/${ITEM_ID}/labels`, { categoryId: CAT_DICA, tagIds: [] }],
      ]),
    );
  });
});
