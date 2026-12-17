import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import type { CategoryItem, LocationRole, TagItem } from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const base = `/locations/${LOCATION_A}`;
const URL_LABELS = `/l/${LOCATION_A}/categorias`;
const CAT_DICA = 'c0000000-0000-4000-8000-000000000001';
const CAT_OLD = 'c0000000-0000-4000-8000-000000000002';
const TAG_CARDIO = 'd0000000-0000-4000-8000-000000000001';

const categories: CategoryItem[] = [
  { id: CAT_DICA, name: 'Dica de saúde', color: 'GREEN', archived: false, postCount: 12 },
  { id: CAT_OLD, name: 'Campanha antiga', color: 'RED', archived: true, postCount: 1 },
];
const tags: TagItem[] = [{ id: TAG_CARDIO, name: 'cardiologia', postCount: 4 }];

type Handler = (req: MockRequest) => Response | Promise<Response>;

function setup(role: LocationRole = 'MANAGER', extra: Record<string, Handler> = {}) {
  signIn('MEMBER');
  return mockApi({
    [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', role)),
    [`GET ${base}/categories`]: () => json({ items: categories }),
    [`GET ${base}/tags`]: () => json({ items: tags }),
    ...extra,
  });
}

const categoriesTable = () => screen.findByRole('table', { name: 'Categorias da sub-conta' });
const tagsTable = () => screen.findByRole('table', { name: 'Tags da sub-conta' });

beforeEach(() => {
  toast.error.mockReset();
  toast.success.mockReset();
});

describe('Categorias e tags: lista (CAT-01.1)', () => {
  it('[CAT-01.1][CAT-01.2] lista as categorias com cor, posts e situação, e as tags com posts', async () => {
    setup();
    renderApp(URL_LABELS);

    const table = await categoriesTable();
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/Dica de saúde.*12.*Ativa/),
      expect.stringMatching(/Campanha antiga.*1.*Arquivada/),
    ]);
    expect(within(await tagsTable()).getByRole('row', { name: /cardiologia.*4/ })).toBeInTheDocument();

    const { violations } = await axe(document.body, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((v) => v.id)).toEqual([]);
  });

  it('[CAT-01.1] cria uma categoria com nome e cor da paleta', async () => {
    const user = userEvent.setup();
    const { calls } = setup('EDITOR', {
      [`POST ${base}/categories`]: (req) =>
        json({
          id: 'c0000000-0000-4000-8000-000000000003',
          ...(req.body as object),
          archived: false,
          postCount: 0,
        }),
    });
    renderApp(URL_LABELS);

    await user.click(await screen.findByRole('button', { name: 'Nova categoria' }));
    const dialog = screen.getByRole('dialog', { name: 'Nova categoria' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Nome' }), 'Depoimento');
    await user.click(within(dialog).getByRole('radio', { name: 'Roxo' }));
    await user.click(within(dialog).getByRole('button', { name: 'Criar categoria' }));

    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ name: 'Depoimento', color: 'PURPLE' }),
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Categoria “Depoimento” criada.'));
  });

  it('[CAT-01.1] nome repetido mostra o erro no formulário', async () => {
    const user = userEvent.setup();
    setup('MANAGER', {
      [`POST ${base}/categories`]: () => apiError(409, 'CATEGORY_NAME_TAKEN'),
    });
    renderApp(URL_LABELS);

    await user.click(await screen.findByRole('button', { name: 'Nova categoria' }));
    const dialog = screen.getByRole('dialog', { name: 'Nova categoria' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Nome' }), 'dica de saude');
    await user.click(within(dialog).getByRole('button', { name: 'Criar categoria' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Já existe uma categoria com este nome nesta sub-conta.',
    );
  });
});

describe('Categorias: editar, arquivar e apagar (CAT-01.2, CAT-01.3)', () => {
  it('[CAT-01.2] edita nome e cor mandando só o que mudou', async () => {
    const user = userEvent.setup();
    const { calls } = setup('MANAGER', {
      [`PATCH ${base}/categories/${CAT_DICA}`]: () => json({ ...categories[0], name: 'Dicas' }),
    });
    renderApp(URL_LABELS);

    await user.click(await screen.findByRole('button', { name: 'Editar a categoria Dica de saúde' }));
    const dialog = screen.getByRole('dialog', { name: 'Editar categoria' });
    const name = within(dialog).getByRole('textbox', { name: 'Nome' });
    expect(within(dialog).getByRole('radio', { name: 'Verde' })).toBeChecked();
    await user.clear(name);
    await user.type(name, 'Dicas');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ name: 'Dicas' }));
  });

  it('[CAT-01.2] arquiva a ativa e desarquiva a arquivada', async () => {
    const user = userEvent.setup();
    const { calls } = setup('MANAGER', {
      [`PATCH ${base}/categories/${CAT_DICA}`]: () => json({ ...categories[0], archived: true }),
      [`PATCH ${base}/categories/${CAT_OLD}`]: () => json({ ...categories[1], archived: false }),
    });
    renderApp(URL_LABELS);

    await user.click(await screen.findByRole('button', { name: 'Arquivar a categoria Dica de saúde' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Categoria arquivada.'));
    await user.click(screen.getByRole('button', { name: 'Desarquivar a categoria Campanha antiga' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Categoria desarquivada.'));

    const patches = calls.filter((c) => c.method === 'PATCH');
    expect(patches.map((c) => [c.path, c.body])).toEqual([
      [`${base}/categories/${CAT_DICA}`, { archived: true }],
      [`${base}/categories/${CAT_OLD}`, { archived: false }],
    ]);
  });

  it('[CAT-01.3] apagar pede confirmação com o número de posts e informa quantos ficaram sem categoria', async () => {
    const user = userEvent.setup();
    const { calls } = setup('MANAGER', {
      [`DELETE ${base}/categories/${CAT_DICA}`]: () => json({ postsCleared: 12 }),
    });
    renderApp(URL_LABELS);

    await user.click(await screen.findByRole('button', { name: 'Apagar a categoria Dica de saúde' }));
    const confirm = screen.getByRole('alertdialog', { name: 'Apagar a categoria “Dica de saúde”?' });
    expect(confirm).toHaveTextContent('12 posts ficarão sem categoria. Os posts não são apagados.');
    await user.click(within(confirm).getByRole('button', { name: 'Apagar categoria' }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Categoria apagada. 12 posts ficaram sem categoria.'),
    );
    expect(calls.some((c) => c.method === 'DELETE' && c.path === `${base}/categories/${CAT_DICA}`)).toBe(
      true,
    );
  });

  it('[CAT-01.2][CAT-01.3] EDITOR cria e edita, mas não arquiva nem apaga; VIEWER só lê', async () => {
    setup('EDITOR');
    const { unmount } = renderApp(URL_LABELS);
    await categoriesTable();
    expect(screen.getByRole('button', { name: 'Nova categoria' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Editar a categoria Dica de saúde' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Arquivar a categoria/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Apagar a/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Renomear a tag cardiologia' })).toBeInTheDocument();
    unmount();

    setup('VIEWER');
    renderApp(URL_LABELS);
    await categoriesTable();
    expect(screen.queryByRole('button', { name: 'Nova categoria' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Editar a categoria/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Renomear a tag/ })).not.toBeInTheDocument();
  });
});

describe('Tags (CAT-02.1, CAT-02.2)', () => {
  it('[CAT-02.1] cria uma tag', async () => {
    const user = userEvent.setup();
    const { calls } = setup('EDITOR', {
      [`POST ${base}/tags`]: () =>
        json({ id: 'd0000000-0000-4000-8000-000000000002', name: 'pediatria', postCount: 0 }),
    });
    renderApp(URL_LABELS);

    await user.click(await screen.findByRole('button', { name: 'Nova tag' }));
    const dialog = screen.getByRole('dialog', { name: 'Nova tag' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Nome' }), '#pediatria');
    await user.click(within(dialog).getByRole('button', { name: 'Criar tag' }));

    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ name: 'pediatria' }));
  });

  it('[CAT-02.2] renomeia e apaga uma tag', async () => {
    const user = userEvent.setup();
    const { calls } = setup('MANAGER', {
      [`PATCH ${base}/tags/${TAG_CARDIO}`]: () => json({ ...tags[0], name: 'cardio' }),
      [`DELETE ${base}/tags/${TAG_CARDIO}`]: () => json({ postsCleared: 4 }),
    });
    renderApp(URL_LABELS);

    await user.click(await screen.findByRole('button', { name: 'Renomear a tag cardiologia' }));
    const dialog = screen.getByRole('dialog', { name: 'Renomear tag' });
    const name = within(dialog).getByRole('textbox', { name: 'Nome' });
    await user.clear(name);
    await user.type(name, 'cardio');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Tag renomeada.'));

    await user.click(screen.getByRole('button', { name: 'Apagar a tag cardiologia' }));
    const confirm = screen.getByRole('alertdialog');
    expect(confirm).toHaveTextContent('A tag sai de 4 posts.');
    await user.click(within(confirm).getByRole('button', { name: 'Apagar tag' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Tag apagada.'));

    expect(calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.body])).toEqual([
      ['PATCH', { name: 'cardio' }],
      ['DELETE', undefined],
    ]);
  });
});
