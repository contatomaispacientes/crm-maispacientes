import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  CalendarResponse,
  IntegrationStatus,
  LocationDto,
  LocationRole,
  Paginated,
  SocialAccountDto,
} from '@crmsociais/shared';
import { json, mockApi } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const base = `/locations/${LOCATION_A}`;
const CALENDAR = `/l/${LOCATION_A}/calendario`;
const NEW_POST = `/l/${LOCATION_A}/posts/novo`;
const ACCOUNT_IG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACCOUNT_FB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const account = (id: string, platform: 'INSTAGRAM' | 'FACEBOOK', name: string): SocialAccountDto => ({
  id,
  platform,
  type: platform === 'INSTAGRAM' ? 'INSTAGRAM_BUSINESS' : 'FACEBOOK_PAGE',
  authProvider: 'META_FACEBOOK',
  name,
  username: null,
  avatarUrl: null,
  status: 'ACTIVE',
  statusReason: null,
  statusReasonLabel: null,
  connectedAt: '2026-11-30T12:00:00.000Z',
  connectedBy: { kind: 'user', name: 'Ana Souza' },
  validity: { kind: 'auto' },
  needsAttention: false,
  canComment: true,
});

const empty: CalendarResponse = { timezone: 'America/Sao_Paulo', items: [], truncated: false, days: [] };
const noAttention: IntegrationStatus = {
  counts: { ACTIVE: 2, NEEDS_REAUTH: 0, DISCONNECTED: 0 },
  actionRequired: [],
};

function setup(role: LocationRole = 'MANAGER') {
  signIn('MEMBER');
  const loc = location(LOCATION_A, 'Clínica Alfa', role);
  return mockApi({
    [`GET ${base}`]: () => json(loc),
    'GET /locations': () =>
      json({ items: [loc], page: 1, pageSize: 50, total: 1 } satisfies Paginated<LocationDto>),
    [`GET ${base}/social-accounts`]: () =>
      json([account(ACCOUNT_IG, 'INSTAGRAM', 'Dra. Alfa'), account(ACCOUNT_FB, 'FACEBOOK', 'Página Alfa')]),
    [`GET ${base}/integration-status`]: () => json(noAttention),
    [`GET ${base}/posts/calendar`]: () => json(empty),
  });
}

async function open(path: string, role?: LocationRole) {
  setup(role);
  const app = renderApp(`${CALENDAR}?${path}`);
  await screen.findByRole('grid');
  return app;
}

const current = (router: ReturnType<typeof renderApp>['router']) => ({
  pathname: router.state.location.pathname,
  search: Object.fromEntries(new URLSearchParams(router.state.location.search)),
});

const cell = (name: string) => screen.getByRole('gridcell', { name });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  // Segunda, 14/12/2026, 12:00 em São Paulo.
  vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('calendário: criar a partir do espaço vazio', () => {
  it('[CMP-08.1] clique às 14:15 de amanhã na Semana abre o composer com o dia e a hora', async () => {
    const user = userEvent.setup();
    const { router } = await open('visao=semana&data=2026-12-14');
    await user.click(cell('Terça-feira, 15/12/2026, 14:15'));
    expect(current(router)).toEqual({ pathname: NEW_POST, search: { data: '2026-12-15', hora: '14:15' } });
  });

  it('[CMP-08.1] clique na grade do Dia também abre com a hora do horário', async () => {
    const user = userEvent.setup();
    const { router } = await open('visao=dia&data=2026-12-16');
    await user.click(cell('Quarta-feira, 16/12/2026, 08:45'));
    expect(current(router).search).toEqual({ data: '2026-12-16', hora: '08:45' });
  });

  it('[CMP-08.2] clique num dia do Mês abre com o dia e 09:00', async () => {
    const user = userEvent.setup();
    const { router } = await open('visao=mes&data=2026-12-14');
    await user.click(cell('Sexta-feira, 18/12/2026'));
    expect(current(router)).toEqual({ pathname: NEW_POST, search: { data: '2026-12-18', hora: '09:00' } });
  });

  it('[CMP-08.2] hoje depois das 09:00, o Mês abre com a próxima hora cheia', async () => {
    vi.setSystemTime(new Date('2026-12-14T13:20:00.000Z')); // 10:20 em São Paulo
    const user = userEvent.setup();
    const { router } = await open('visao=mes&data=2026-12-14');
    await user.click(cell('Segunda-feira, 14/12/2026'));
    expect(current(router).search).toEqual({ data: '2026-12-14', hora: '11:00' });
  });

  it('[CMP-08.3] horário passado na grade e dia passado no Mês não reagem', async () => {
    const user = userEvent.setup();
    const { router } = await open('visao=semana&data=2026-12-14');
    await user.click(cell('Segunda-feira, 14/12/2026, 11:45'));
    await user.click(cell('Domingo, 13/12/2026, 18:00'));
    expect(current(router).pathname).toBe(CALENDAR);

    await user.click(screen.getByRole('button', { name: 'Mês' }));
    await user.click(cell('Domingo, 13/12/2026'));
    expect(current(router).pathname).toBe(CALENDAR);

    // Hoje, horário seguinte ao atual, reage.
    await user.click(screen.getByRole('button', { name: 'Semana' }));
    await user.click(cell('Segunda-feira, 14/12/2026, 12:15'));
    expect(current(router).search).toEqual({ data: '2026-12-14', hora: '12:15' });
  });

  it('[CMP-08.4] filtro com uma conta leva `conta`; com duas, não', async () => {
    const user = userEvent.setup();
    const one = await open(`visao=mes&data=2026-12-14&contas=${ACCOUNT_IG}`);
    await user.click(cell('Sexta-feira, 18/12/2026'));
    expect(current(one.router).search).toEqual({ data: '2026-12-18', hora: '09:00', conta: ACCOUNT_IG });
    one.unmount();

    const two = await open(`visao=mes&data=2026-12-14&contas=${ACCOUNT_IG},${ACCOUNT_FB}`);
    await user.click(cell('Sexta-feira, 18/12/2026'));
    expect(current(two.router).search).toEqual({ data: '2026-12-18', hora: '09:00' });
  });

  it('[CMP-08.5] VIEWER não tem a ação: clique e Enter não abrem o composer', async () => {
    const user = userEvent.setup();
    const { router } = await open('visao=mes&data=2026-12-14', 'VIEWER');
    const target = cell('Sexta-feira, 18/12/2026');
    expect(target).not.toHaveAttribute('data-creatable');
    await user.click(target);
    await user.keyboard('{Enter}');
    expect(current(router).pathname).toBe(CALENDAR);
  });

  it('[CMP-08.1] EDITOR também cria pela grade', async () => {
    const user = userEvent.setup();
    const { router } = await open('visao=dia&data=2026-12-15', 'EDITOR');
    await user.click(cell('Terça-feira, 15/12/2026, 14:15'));
    expect(current(router).search).toEqual({ data: '2026-12-15', hora: '14:15' });
  });

  it('[CMP-08.1] [CMP-08.2] Enter no espaço vazio faz o mesmo que o clique', async () => {
    const user = userEvent.setup();
    const month = await open('visao=mes&data=2026-12-14');
    act(() => cell('Sexta-feira, 18/12/2026').focus());
    await user.keyboard('{Enter}');
    expect(current(month.router).search).toEqual({ data: '2026-12-18', hora: '09:00' });
    month.unmount();

    const grid = await open('visao=semana&data=2026-12-14');
    act(() => cell('Terça-feira, 15/12/2026, 14:15').focus());
    await user.keyboard('{Enter}');
    expect(current(grid.router).search).toEqual({ data: '2026-12-15', hora: '14:15' });
  });
});
