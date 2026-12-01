import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AuditLogDto, Paginated } from '@crmsociais/shared';
import { apiError, json, mockApi } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const entry: AuditLogDto = {
  id: '1',
  action: 'user.invited',
  entity: 'user',
  entityId: 'x',
  locationId: null,
  userId: 'u',
  userName: 'Ana Souza',
  data: { token: 'nao-deve-aparecer' },
  createdAt: '2026-11-30T15:30:00.000Z',
};
const inLocation: AuditLogDto = {
  ...entry,
  id: '2',
  action: 'asset.uploaded',
  locationId: LOCATION_A,
  userName: null,
};

const page = (items: AuditLogDto[]): Paginated<AuditLogDto> => ({
  items,
  page: 1,
  pageSize: 20,
  total: items.length,
});
const locations = {
  'GET /locations': () =>
    json({ items: [location(LOCATION_A, 'Clínica Alfa')], page: 1, pageSize: 100, total: 1 }),
};

beforeEach(() => signIn('OWNER'));

describe('tela de auditoria', () => {
  it('[FND-10.2] lista ação, quem, quando (São Paulo) e sub-conta, sem expor o payload', async () => {
    mockApi({ ...locations, 'GET /audit-logs': () => json(page([entry, inLocation])) });
    renderApp('/agencia/auditoria');

    const table = await screen.findByRole('table', { name: 'Registros de auditoria' });
    expect(within(table).getByText('Convite enviado')).toBeInTheDocument();
    expect(within(table).getAllByText('30/11/2026, 12:30')).toHaveLength(2);
    expect(within(table).getByText('Sistema')).toBeInTheDocument();
    await waitFor(() => expect(within(table).getByText('Clínica Alfa')).toBeInTheDocument());
    expect(screen.queryByText(/nao-deve-aparecer/)).not.toBeInTheDocument();
  });

  it('[FND-10.2] filtros da URL vão para a API: sub-conta, ação e período', async () => {
    const { calls } = mockApi({ ...locations, 'GET /audit-logs': () => json(page([entry])) });
    renderApp(
      `/agencia/auditoria?subconta=${LOCATION_A}&acao=asset.uploaded&de=2026-11-01&ate=2026-11-30&pagina=2`,
    );

    await screen.findByRole('table');
    const list = calls.find((call) => call.path === '/audit-logs');
    expect(Object.fromEntries(list!.query)).toMatchObject({
      locationId: LOCATION_A,
      action: 'asset.uploaded',
      from: '2026-11-01',
      to: '2026-11-30',
      page: '2',
    });
  });

  it('[FND-10.2] ação desconhecida na URL é ignorada', async () => {
    const { calls } = mockApi({ ...locations, 'GET /audit-logs': () => json(page([entry])) });
    renderApp('/agencia/auditoria?acao=drop.table');

    await screen.findByRole('table');
    expect(calls.find((call) => call.path === '/audit-logs')?.query.has('action')).toBe(false);
  });

  it('[FND-10.2] escolher filtros grava na URL e "Limpar filtros" remove', async () => {
    mockApi({ ...locations, 'GET /audit-logs': () => json(page([entry])) });
    const actor = userEvent.setup();
    const { router } = renderApp('/agencia/auditoria');

    await actor.selectOptions(await screen.findByLabelText('Ação'), 'auth.login');
    await waitFor(() => expect(router.state.location.search).toBe('?acao=auth.login'));
    fireEvent.change(screen.getByLabelText('De'), { target: { value: '2026-11-10' } });
    await waitFor(() => expect(router.state.location.search).toContain('de=2026-11-10'));

    await actor.click(screen.getByRole('button', { name: 'Limpar filtros' }));
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('[FND-10.2] período invertido avisa e não consulta a API com ele', async () => {
    const { calls } = mockApi({ ...locations, 'GET /audit-logs': () => json(page([entry])) });
    renderApp('/agencia/auditoria?de=2026-11-30&ate=2026-11-01');

    expect(
      await screen.findByText('A data final precisa ser igual ou posterior à inicial.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(
      calls
        .filter((call) => call.path === '/audit-logs')
        .every((call) => call.query.get('from') !== call.query.get('to')),
    ).toBe(true);
  });

  it('[FND-11.6] vazio e erro com "Tentar de novo"', async () => {
    let falhar = true;
    mockApi({
      ...locations,
      'GET /audit-logs': () => (falhar ? apiError(500, 'INTERNAL_ERROR') : json(page([]))),
    });
    const actor = userEvent.setup();
    renderApp('/agencia/auditoria');

    const retry = await screen.findByRole('button', { name: 'Tentar de novo' });
    falhar = false;
    await actor.click(retry);

    expect(await screen.findByText('Nenhum registro ainda')).toBeInTheDocument();
  });

  it('[FND-11.5] MEMBER não abre a auditoria', async () => {
    signIn('MEMBER');
    mockApi({ ...locations });
    renderApp('/agencia/auditoria');
    await waitFor(() => expect(screen.queryByRole('table')).not.toBeInTheDocument());
    expect(screen.queryByLabelText('Ação')).not.toBeInTheDocument();
  });
});
