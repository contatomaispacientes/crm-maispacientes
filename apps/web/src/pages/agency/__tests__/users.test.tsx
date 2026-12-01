import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Paginated, UserDto } from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { renderApp, signIn } from '@/test/render';

const base: UserDto = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  name: 'Bia Lima',
  email: 'bia@exemplo.com',
  agencyRole: 'MEMBER',
  status: 'ACTIVE',
  totpEnabled: true,
  lastLoginAt: '2026-11-30T15:00:00.000Z',
  createdAt: '2026-11-01T12:00:00.000Z',
};
const dono: UserDto = {
  ...base,
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  name: 'Carla Dona',
  agencyRole: 'OWNER',
};
const pendente: UserDto = {
  ...base,
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  name: 'Davi Novo',
  status: 'PENDING',
  totpEnabled: false,
  lastLoginAt: null,
};

const page = (items: UserDto[], total = items.length): Paginated<UserDto> => ({
  items,
  page: 1,
  pageSize: 20,
  total,
});
const noLocations = { 'GET /locations': () => json({ items: [], page: 1, pageSize: 50, total: 0 }) };

describe('tela de usuários', () => {
  beforeEach(() => signIn('OWNER'));

  it('[FND-05.4] lista com papel, situação e 2 etapas; filtros e ordem vão para a API a partir da URL', async () => {
    const { calls } = mockApi({ ...noLocations, 'GET /users': () => json(page([base, pendente])) });
    renderApp('/agencia/usuarios?busca=bia&papel=MEMBER&situacao=PENDING&ordem=created_desc&pagina=2');

    const table = await screen.findByRole('table', { name: 'Usuários da agência' });
    expect(within(table).getByText('Convite pendente')).toBeInTheDocument();
    expect(within(table).getByText('Nunca')).toBeInTheDocument();
    const list = calls.find((call) => call.path === '/users');
    expect(Object.fromEntries(list!.query)).toMatchObject({
      search: 'bia',
      agencyRole: 'MEMBER',
      status: 'PENDING',
      sort: 'created_desc',
      page: '2',
    });
  });

  it('[FND-05.4] valor de ordenação fora da lista cai no padrão', async () => {
    const { calls } = mockApi({ ...noLocations, 'GET /users': () => json(page([base])) });
    renderApp('/agencia/usuarios?ordem=password_hash');

    await screen.findByRole('table');
    expect(calls.find((call) => call.path === '/users')?.query.get('sort')).toBe('name_asc');
  });

  it('[FND-05.1] convida com nome, e-mail e papel e recarrega a lista', async () => {
    let invited: MockRequest | undefined;
    mockApi({
      ...noLocations,
      'GET /users': () => json(page([base])),
      'POST /users/invite': (req) => {
        invited = req;
        return json({ ...pendente, name: 'Davi Novo', email: 'davi@exemplo.com' }, 201);
      },
    });
    const actor = userEvent.setup();
    renderApp('/agencia/usuarios');

    await actor.click(await screen.findByRole('button', { name: 'Convidar usuário' }));
    const dialog = await screen.findByRole('dialog', { name: 'Convidar usuário' });
    await actor.type(within(dialog).getByLabelText('Nome'), 'Davi Novo');
    await actor.type(within(dialog).getByLabelText('E-mail'), 'davi@exemplo.com');
    await actor.selectOptions(within(dialog).getByLabelText('Papel na agência'), 'ADMIN');
    await actor.click(within(dialog).getByRole('button', { name: 'Enviar convite' }));

    await waitFor(() =>
      expect(invited?.body).toEqual({ name: 'Davi Novo', email: 'davi@exemplo.com', agencyRole: 'ADMIN' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('[FND-05.1] e-mail inválido é recusado antes de chamar a API', async () => {
    const { calls } = mockApi({ ...noLocations, 'GET /users': () => json(page([base])) });
    const actor = userEvent.setup();
    renderApp('/agencia/usuarios');

    await actor.click(await screen.findByRole('button', { name: 'Convidar usuário' }));
    const dialog = await screen.findByRole('dialog');
    await actor.type(within(dialog).getByLabelText('Nome'), 'Davi Novo');
    await actor.type(within(dialog).getByLabelText('E-mail'), 'davi');
    await actor.click(within(dialog).getByRole('button', { name: 'Enviar convite' }));

    expect(await within(dialog).findByText('Informe um e-mail válido.')).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('[FND-05.1] EMAIL_IN_USE aparece no campo e-mail', async () => {
    mockApi({
      ...noLocations,
      'GET /users': () => json(page([base])),
      'POST /users/invite': () => apiError(409, 'EMAIL_IN_USE', 'Em uso'),
    });
    const actor = userEvent.setup();
    renderApp('/agencia/usuarios');

    await actor.click(await screen.findByRole('button', { name: 'Convidar usuário' }));
    const dialog = await screen.findByRole('dialog');
    await actor.type(within(dialog).getByLabelText('Nome'), 'Bia Lima');
    await actor.type(within(dialog).getByLabelText('E-mail'), 'bia@exemplo.com');
    await actor.click(within(dialog).getByRole('button', { name: 'Enviar convite' }));

    expect(await within(dialog).findByText('Já existe um usuário com esse e-mail.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('E-mail')).toHaveAttribute('aria-invalid', 'true');
  });

  it('[FND-05.9] ADMIN não vê a opção de dono ao convidar nem ações sobre um dono', async () => {
    signIn('ADMIN');
    mockApi({ ...noLocations, 'GET /users': () => json(page([dono, base])) });
    const actor = userEvent.setup();
    renderApp('/agencia/usuarios');

    await screen.findByRole('table');
    const rowOf = (name: string) => screen.getByText(name, { selector: 'div' }).closest('tr')!;
    expect(within(rowOf('Carla Dona')).queryByRole('button')).not.toBeInTheDocument();
    expect(within(rowOf('Bia Lima')).getByRole('button', { name: /Editar/ })).toBeInTheDocument();

    await actor.click(screen.getByRole('button', { name: 'Convidar usuário' }));
    const dialog = await screen.findByRole('dialog');
    const options = within(within(dialog).getByLabelText('Papel na agência')).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Administrador', 'Membro']);
  });

  it('[FND-05.9] OWNER vê a opção de dono', async () => {
    mockApi({ ...noLocations, 'GET /users': () => json(page([base])) });
    const actor = userEvent.setup();
    renderApp('/agencia/usuarios');

    await actor.click(await screen.findByRole('button', { name: 'Convidar usuário' }));
    const dialog = await screen.findByRole('dialog');
    const options = within(within(dialog).getByLabelText('Papel na agência')).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toContain('Dono');
  });

  it('[FND-05.4] altera o papel enviando só o que mudou', async () => {
    let patched: MockRequest | undefined;
    mockApi({
      ...noLocations,
      'GET /users': () => json(page([base])),
      [`PATCH /users/${base.id}`]: (req) => {
        patched = req;
        return json({ ...base, agencyRole: 'ADMIN' });
      },
    });
    const actor = userEvent.setup();
    renderApp('/agencia/usuarios');

    await actor.click(await screen.findByRole('button', { name: /Editar/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Editar usuário' });
    await actor.selectOptions(within(dialog).getByLabelText('Papel na agência'), 'ADMIN');
    await actor.click(within(dialog).getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(patched?.body).toEqual({ agencyRole: 'ADMIN' }));
  });

  it('[FND-05.8] LAST_OWNER ao rebaixar mostra a mensagem e mantém o diálogo', async () => {
    mockApi({
      ...noLocations,
      'GET /users': () => json(page([dono])),
      [`PATCH /users/${dono.id}`]: () => apiError(409, 'LAST_OWNER', 'x'),
    });
    const actor = userEvent.setup();
    renderApp('/agencia/usuarios');

    await actor.click(await screen.findByRole('button', { name: /Editar/ }));
    const dialog = await screen.findByRole('dialog');
    await actor.selectOptions(within(dialog).getByLabelText('Papel na agência'), 'ADMIN');
    await actor.click(within(dialog).getByRole('button', { name: 'Salvar' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'A agência precisa ter pelo menos um dono ativo.',
    );
  });

  it('[FND-05.8] LAST_OWNER ao desativar mostra a mensagem na confirmação', async () => {
    mockApi({
      ...noLocations,
      'GET /users': () => json(page([dono])),
      [`POST /users/${dono.id}/deactivate`]: () => apiError(409, 'LAST_OWNER', 'x'),
    });
    const actor = userEvent.setup();
    renderApp('/agencia/usuarios');

    await actor.click(await screen.findByRole('button', { name: /Desativar/ }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Desativar Carla Dona?' });
    await actor.click(within(confirm).getByRole('button', { name: 'Desativar' }));

    expect(await within(confirm).findByRole('alert')).toHaveTextContent('pelo menos um dono ativo');
  });

  it('[FND-05.4] desativa e reativa pelas rotas próprias, com confirmação', async () => {
    const posts: string[] = [];
    const inativo = {
      ...base,
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      name: 'Eva Off',
      status: 'INACTIVE' as const,
    };
    mockApi({
      ...noLocations,
      'GET /users': () => json(page([base, inativo])),
      [`POST /users/${base.id}/deactivate`]: (req) => (
        posts.push(req.path),
        json({ ...base, status: 'INACTIVE' })
      ),
      [`POST /users/${inativo.id}/activate`]: (req) => (
        posts.push(req.path),
        json({ ...inativo, status: 'ACTIVE' })
      ),
    });
    const actor = userEvent.setup();
    renderApp('/agencia/usuarios');

    await actor.click(await screen.findByRole('button', { name: /Desativar Bia/ }));
    expect(posts).toHaveLength(0);
    await actor.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Desativar' }),
    );
    await waitFor(() => expect(posts).toEqual([`/users/${base.id}/deactivate`]));

    await actor.click(await screen.findByRole('button', { name: /Reativar Eva/ }));
    await actor.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Reativar' }),
    );
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toBe(`/users/${inativo.id}/activate`);
  });

  it('[FND-05.4] reenvia o convite só de quem está pendente', async () => {
    const posts: string[] = [];
    mockApi({
      ...noLocations,
      'GET /users': () => json(page([base, pendente])),
      [`POST /users/${pendente.id}/resend-invite`]: (req) => (
        posts.push(req.path),
        new Response(null, { status: 204 })
      ),
    });
    const actor = userEvent.setup();
    renderApp('/agencia/usuarios');

    await screen.findByRole('table');
    expect(screen.getAllByRole('button', { name: /Reenviar convite/ })).toHaveLength(1);
    await actor.click(screen.getByRole('button', { name: /Reenviar convite/ }));

    await waitFor(() => expect(posts).toEqual([`/users/${pendente.id}/resend-invite`]));
  });

  it('[FND-03.6] só o dono redefine as 2 etapas, e nunca as próprias', async () => {
    const posts: string[] = [];
    // O usuário da sessão (render.tsx) tem este id: a própria conta não tem o botão.
    const eu = {
      ...base,
      id: '99999999-9999-4999-8999-999999999999',
      name: 'Ana Souza',
      agencyRole: 'OWNER' as const,
    };
    mockApi({
      ...noLocations,
      'GET /users': () => json(page([eu, base])),
      [`POST /users/${base.id}/reset-totp`]: (req) => (
        posts.push(req.path),
        new Response(null, { status: 204 })
      ),
    });
    const actor = userEvent.setup();
    renderApp('/agencia/usuarios');

    await screen.findByRole('table');
    expect(screen.getAllByRole('button', { name: /Redefinir 2 etapas/ })).toHaveLength(1);
    await actor.click(screen.getByRole('button', { name: /Redefinir 2 etapas/ }));
    await actor.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Redefinir' }),
    );

    await waitFor(() => expect(posts).toEqual([`/users/${base.id}/reset-totp`]));
  });

  it('[FND-03.6] ADMIN não vê "Redefinir 2 etapas"', async () => {
    signIn('ADMIN');
    mockApi({ ...noLocations, 'GET /users': () => json(page([base])) });
    renderApp('/agencia/usuarios');

    await screen.findByRole('table');
    expect(screen.queryByRole('button', { name: /Redefinir 2 etapas/ })).not.toBeInTheDocument();
  });

  it('[FND-11.5] MEMBER não abre a tela de usuários', async () => {
    signIn('MEMBER');
    mockApi({ ...noLocations });
    renderApp('/agencia/usuarios');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Convidar usuário' })).not.toBeInTheDocument(),
    );
  });
});
