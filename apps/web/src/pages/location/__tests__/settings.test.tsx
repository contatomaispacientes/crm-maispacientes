import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MemberDto, Paginated, UserDto } from '@crmsociais/shared';
import { apiError, json, mockApi } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const base = `/locations/${LOCATION_A}`;
const URL_SETTINGS = `/l/${LOCATION_A}/configuracoes`;

const bia: MemberDto = {
  userId: 'u1',
  name: 'Bia Lima',
  email: 'bia@x.com',
  status: 'ACTIVE',
  role: 'EDITOR',
};
const caio: UserDto = {
  id: 'u2',
  name: 'Caio Reis',
  email: 'caio@x.com',
  agencyRole: 'MEMBER',
  status: 'ACTIVE',
  totpEnabled: false,
  lastLoginAt: null,
  createdAt: '2026-11-30T12:00:00.000Z',
};
const users = (items: UserDto[]): Paginated<UserDto> => ({
  items,
  page: 1,
  pageSize: 100,
  total: items.length,
});

beforeEach(() => signIn('OWNER'));

describe('configurações da sub-conta', () => {
  it('[FND-11.7] OWNER edita o nome e o fuso; só o que mudou vai no PATCH', async () => {
    const { calls } = mockApi({
      [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa')),
      [`GET ${base}/members`]: () => json([bia]),
      'GET /users': () => json(users([])),
      [`PATCH ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa Plus')),
    });
    const actor = userEvent.setup();
    renderApp(URL_SETTINGS);

    const name = await screen.findByLabelText('Nome');
    await actor.clear(name);
    await actor.type(name, 'Clínica Alfa Plus');
    await actor.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ name: 'Clínica Alfa Plus' });
  });

  it('[FND-04.1] LOCATION_NAME_TAKEN aparece no campo nome', async () => {
    mockApi({
      [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa')),
      [`GET ${base}/members`]: () => json([]),
      'GET /users': () => json(users([])),
      [`PATCH ${base}`]: () => apiError(409, 'LOCATION_NAME_TAKEN'),
    });
    const actor = userEvent.setup();
    renderApp(URL_SETTINGS);

    const name = await screen.findByLabelText('Nome');
    await actor.clear(name);
    await actor.type(name, 'Outra');
    await actor.click(screen.getByRole('button', { name: 'Salvar' }));

    expect(await screen.findByText('Já existe uma sub-conta ativa com esse nome.')).toBeInTheDocument();
  });

  it('[FND-05.5] MANAGER vê nome, fuso e membros só para leitura', async () => {
    signIn('MEMBER');
    mockApi({
      [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', 'MANAGER')),
      [`GET ${base}/members`]: () => json([bia]),
    });
    renderApp(URL_SETTINGS);

    expect(await screen.findByText('Bia Lima')).toBeInTheDocument();
    expect(screen.getByLabelText('Nome')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Salvar' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Incluir membro')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remover/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Papel de Bia Lima')).not.toBeInTheDocument();
    expect(screen.getByText('Editor')).toBeInTheDocument();
  });

  it('[FND-05.5] inclui um membro com papel e ele entra na lista', async () => {
    let members: MemberDto[] = [bia];
    const { calls } = mockApi({
      [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa')),
      [`GET ${base}/members`]: () => json(members),
      'GET /users': () => json(users([caio])),
      [`PUT ${base}/members/u2`]: (req) => {
        const added: MemberDto = {
          userId: 'u2',
          name: 'Caio Reis',
          email: 'caio@x.com',
          status: 'ACTIVE',
          role: (req.body as { role: MemberDto['role'] }).role,
        };
        members = [...members, added];
        return json(added);
      },
    });
    const actor = userEvent.setup();
    renderApp(URL_SETTINGS);

    await screen.findByRole('table', { name: 'Membros da sub-conta' });
    await actor.selectOptions(await screen.findByLabelText('Incluir membro'), 'u2');
    await actor.selectOptions(screen.getByLabelText('Papel'), 'MANAGER');
    await actor.click(screen.getByRole('button', { name: 'Incluir' }));

    const table = await screen.findByRole('table', { name: 'Membros da sub-conta' });
    await within(table).findByRole('cell', { name: 'Caio Reis' });
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ role: 'MANAGER' });
    expect(calls.find((c) => c.path === '/users')?.query.get('agencyRole')).toBe('MEMBER');
  });

  it('[FND-05.5] troca o papel de um membro', async () => {
    const { calls } = mockApi({
      [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa')),
      [`GET ${base}/members`]: () => json([bia]),
      'GET /users': () => json(users([])),
      [`PUT ${base}/members/u1`]: () => json({ ...bia, role: 'VIEWER' }),
    });
    const actor = userEvent.setup();
    renderApp(URL_SETTINGS);

    await actor.selectOptions(await screen.findByLabelText('Papel de Bia Lima'), 'VIEWER');

    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ role: 'VIEWER' }));
  });

  it('[FND-05.5] remove um membro depois de confirmar', async () => {
    let members = [bia];
    const { calls } = mockApi({
      [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa')),
      [`GET ${base}/members`]: () => json(members),
      'GET /users': () => json(users([])),
      [`DELETE ${base}/members/u1`]: () => {
        members = [];
        return new Response(null, { status: 204 });
      },
    });
    const actor = userEvent.setup();
    renderApp(URL_SETTINGS);

    await actor.click(await screen.findByRole('button', { name: /Remover/ }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    const dialog = await screen.findByRole('alertdialog');
    await actor.click(within(dialog).getByRole('button', { name: 'Remover' }));

    expect(await screen.findByText('Nenhum membro vinculado')).toBeInTheDocument();
  });

  it('[FND-04.4] sub-conta arquivada mostra aviso e bloqueia as ações', async () => {
    mockApi({
      [`GET ${base}`]: () => json({ ...location(LOCATION_A, 'Clínica Alfa'), status: 'ARCHIVED' }),
      [`GET ${base}/members`]: () => json([bia]),
    });
    renderApp(URL_SETTINGS);

    expect(await screen.findByText(/está arquivada/)).toBeInTheDocument();
    await screen.findByRole('table', { name: 'Membros da sub-conta' });
    expect(screen.getByLabelText('Nome')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Salvar' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Incluir membro')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remover/ })).not.toBeInTheDocument();
  });
});
