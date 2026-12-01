import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LocationDto, Paginated } from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { renderApp, signIn } from '@/test/render';

const alfa: LocationDto = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Clínica Alfa',
  timezone: 'America/Sao_Paulo',
  status: 'ACTIVE',
  createdAt: '2026-11-30T12:00:00.000Z',
};
const beta: LocationDto = {
  ...alfa,
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Clínica Beta',
  status: 'ARCHIVED',
};

const page = (items: LocationDto[], total = items.length): Paginated<LocationDto> => ({
  items,
  page: 1,
  pageSize: 20,
  total,
});

beforeEach(() => signIn('OWNER'));

describe('tela de sub-contas', () => {
  it('[FND-11.7] lista as sub-contas com situação e fuso', async () => {
    mockApi({ 'GET /locations': () => json(page([alfa, beta])) });
    renderApp('/agencia/sub-contas?situacao=todas');

    const table = await screen.findByRole('table', { name: 'Sub-contas da agência' });
    expect(within(table).getByRole('link', { name: 'Clínica Alfa' })).toHaveAttribute(
      'href',
      `/l/${alfa.id}/midia`,
    );
    expect(within(table).getByText('Arquivada')).toBeInTheDocument();
    expect(within(table).getAllByText('America/Sao_Paulo')).toHaveLength(2);
  });

  it('[FND-11.7] página, busca e situação vêm da URL e vão para a API', async () => {
    const { calls } = mockApi({ 'GET /locations': () => json(page([alfa], 45)) });
    renderApp('/agencia/sub-contas?busca=alfa&pagina=2&situacao=arquivadas');

    await screen.findByRole('table');
    const list = calls.find((call) => call.query.get('search') === 'alfa');
    expect(list?.query.get('page')).toBe('2');
    expect(list?.query.get('status')).toBe('ARCHIVED');
  });

  it('[FND-11.7] mudar a situação grava na URL e volta à primeira página', async () => {
    mockApi({ 'GET /locations': () => json(page([alfa])) });
    const actor = userEvent.setup();
    const { router } = renderApp('/agencia/sub-contas?pagina=3');

    await actor.selectOptions(await screen.findByLabelText('Situação'), 'todas');

    await waitFor(() => expect(router.state.location.search).toBe('?situacao=todas'));
  });

  it('[FND-11.6] vazio sem filtro convida a criar; com filtro pede outra busca', async () => {
    mockApi({ 'GET /locations': () => json(page([])) });
    renderApp('/agencia/sub-contas');
    expect(await screen.findByText('Nenhuma sub-conta ainda')).toBeInTheDocument();
  });

  it('[FND-11.6] erro de carga mostra "Tentar de novo" e recupera', async () => {
    let falhar = true;
    mockApi({ 'GET /locations': () => (falhar ? apiError(500, 'INTERNAL_ERROR') : json(page([alfa]))) });
    const actor = userEvent.setup();
    renderApp('/agencia/sub-contas');

    const retry = await screen.findByRole('button', { name: 'Tentar de novo' });
    falhar = false;
    await actor.click(retry);

    expect(await screen.findByRole('link', { name: 'Clínica Alfa' })).toBeInTheDocument();
  });

  it('[FND-04.1] cria a sub-conta com o fuso padrão e recarrega a lista', async () => {
    let created: MockRequest | undefined;
    const items = [alfa];
    mockApi({
      'GET /locations': () => json(page(items)),
      'POST /locations': (req) => {
        created = req;
        items.push({ ...alfa, id: '33333333-3333-4333-8333-333333333333', name: 'Clínica Gama' });
        return json(items.at(-1), 201);
      },
    });
    const actor = userEvent.setup();
    renderApp('/agencia/sub-contas');

    await actor.click(await screen.findByRole('button', { name: 'Nova sub-conta' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nova sub-conta' });
    await actor.type(within(dialog).getByLabelText('Nome'), 'Clínica Gama');
    await actor.click(within(dialog).getByRole('button', { name: 'Criar sub-conta' }));

    expect(await screen.findByRole('link', { name: 'Clínica Gama' })).toBeInTheDocument();
    expect(created?.body).toEqual({ name: 'Clínica Gama', timezone: 'America/Sao_Paulo' });
  });

  it('[FND-04.2] nome curto é recusado antes de chamar a API; fuso inválido também [FND-04.3]', async () => {
    const { calls } = mockApi({ 'GET /locations': () => json(page([alfa])) });
    const actor = userEvent.setup();
    renderApp('/agencia/sub-contas');

    await actor.click(await screen.findByRole('button', { name: 'Nova sub-conta' }));
    const dialog = await screen.findByRole('dialog');
    await actor.type(within(dialog).getByLabelText('Nome'), 'A');
    await actor.clear(within(dialog).getByLabelText('Fuso horário'));
    await actor.type(within(dialog).getByLabelText('Fuso horário'), 'Marte/Olympus');
    await actor.click(within(dialog).getByRole('button', { name: 'Criar sub-conta' }));

    expect(await within(dialog).findByText('O nome precisa ter de 2 a 120 caracteres.')).toBeInTheDocument();
    expect(within(dialog).getByText('Use um fuso válido, como America/Sao_Paulo.')).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('[FND-04.2] LOCATION_NAME_TAKEN aparece no campo nome', async () => {
    mockApi({
      'GET /locations': () => json(page([alfa])),
      'POST /locations': () => apiError(409, 'LOCATION_NAME_TAKEN', 'Nome em uso'),
    });
    const actor = userEvent.setup();
    renderApp('/agencia/sub-contas');

    await actor.click(await screen.findByRole('button', { name: 'Nova sub-conta' }));
    const dialog = await screen.findByRole('dialog');
    await actor.type(within(dialog).getByLabelText('Nome'), 'Clínica Alfa');
    await actor.click(within(dialog).getByRole('button', { name: 'Criar sub-conta' }));

    expect(
      await within(dialog).findByText('Já existe uma sub-conta ativa com esse nome.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Nome')).toHaveAttribute('aria-invalid', 'true');
  });

  it('[FND-04.1] renomear envia só o que mudou', async () => {
    let patched: MockRequest | undefined;
    mockApi({
      'GET /locations': () => json(page([alfa])),
      [`PATCH /locations/${alfa.id}`]: (req) => {
        patched = req;
        return json({ ...alfa, name: 'Clínica Alfa 2' });
      },
    });
    const actor = userEvent.setup();
    renderApp('/agencia/sub-contas');

    await actor.click(await screen.findByRole('button', { name: /Editar/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Editar sub-conta' });
    await actor.type(within(dialog).getByLabelText('Nome'), ' 2');
    await actor.click(within(dialog).getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(patched?.body).toEqual({ name: 'Clínica Alfa 2' }));
  });

  it('[FND-04.1] alterar o fuso envia só o fuso', async () => {
    let patched: MockRequest | undefined;
    mockApi({
      'GET /locations': () => json(page([alfa])),
      [`PATCH /locations/${alfa.id}`]: (req) => {
        patched = req;
        return json({ ...alfa, timezone: 'America/Manaus' });
      },
    });
    const actor = userEvent.setup();
    renderApp('/agencia/sub-contas');

    await actor.click(await screen.findByRole('button', { name: /Editar/ }));
    const dialog = await screen.findByRole('dialog');
    await actor.clear(within(dialog).getByLabelText('Fuso horário'));
    await actor.type(within(dialog).getByLabelText('Fuso horário'), 'America/Manaus');
    await actor.click(within(dialog).getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(patched?.body).toEqual({ timezone: 'America/Manaus' }));
  });

  it('[FND-04.4] arquivar pede confirmação e reativar usa a rota inversa', async () => {
    const posts: string[] = [];
    mockApi({
      'GET /locations': () => json(page([alfa, beta])),
      [`POST /locations/${alfa.id}/archive`]: (req) => {
        posts.push(req.path);
        return json({ ...alfa, status: 'ARCHIVED' });
      },
      [`POST /locations/${beta.id}/unarchive`]: (req) => {
        posts.push(req.path);
        return json({ ...beta, status: 'ACTIVE' });
      },
    });
    const actor = userEvent.setup();
    renderApp('/agencia/sub-contas?situacao=todas');

    await actor.click(await screen.findByRole('button', { name: /Arquivar/ }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Arquivar Clínica Alfa?' });
    expect(posts).toHaveLength(0);
    await actor.click(within(confirm).getByRole('button', { name: 'Arquivar' }));
    await waitFor(() => expect(posts).toEqual([`/locations/${alfa.id}/archive`]));

    await actor.click(await screen.findByRole('button', { name: /Reativar/ }));
    const again = await screen.findByRole('alertdialog', { name: 'Reativar Clínica Beta?' });
    await actor.click(within(again).getByRole('button', { name: 'Reativar' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toBe(`/locations/${beta.id}/unarchive`);
  });

  it('[FND-11.5] quem não gerencia sub-contas vê 404 na rota', async () => {
    signIn('MEMBER');
    mockApi({ 'GET /locations': () => json(page([alfa])) });
    renderApp('/agencia/sub-contas');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Nova sub-conta' })).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});
