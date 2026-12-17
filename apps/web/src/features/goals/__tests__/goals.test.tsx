import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import {
  ALERT_DEFAULTS,
  type GoalsProgressResponse,
  type GoalsResponse,
  type LocationDto,
  type LocationRole,
  type Paginated,
  type SocialAccountDto,
} from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';
import { goalMonths } from '../goals-api';
import { parseGoalTarget } from '../goals-settings';

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast, Toaster: () => null }));

const AXE_OPTIONS = { rules: { 'color-contrast': { enabled: false } } };
const base = `/locations/${LOCATION_A}`;
const SETTINGS = `/l/${LOCATION_A}/configuracoes`;
const STATISTICS = `/l/${LOCATION_A}/estatisticas`;

const instagram: SocialAccountDto = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  platform: 'INSTAGRAM',
  type: 'INSTAGRAM_BUSINESS',
  authProvider: 'META_FACEBOOK',
  name: 'Dra. Alfa',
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
};

const saved: GoalsResponse = {
  goals: [
    { metric: 'POSTS', target: 8 },
    { metric: 'REACH', target: 10000 },
  ],
  alerts: { ...ALERT_DEFAULTS },
  updatedAt: '2026-12-10T12:00:00.000Z',
  updatedBy: 'Ana Souza',
};
const empty: GoalsResponse = { goals: [], alerts: { ...ALERT_DEFAULTS }, updatedAt: null, updatedBy: null };

const freshness = { oldestSuccessAt: '2026-12-14T14:45:00.000Z', accounts: [] };
const progress = (month: string, goals: GoalsProgressResponse['goals']): GoalsProgressResponse => ({
  month,
  closed: month !== '2026-12',
  dayOfMonth: month === '2026-12' ? 14 : 30,
  daysInMonth: month === '2026-12' ? 31 : 30,
  goals,
  freshness,
});
const decemberGoals: GoalsProgressResponse['goals'] = [
  { metric: 'POSTS', target: 8, current: 5, expected: 3.6129, status: 'ON_TRACK' },
  { metric: 'REACH', target: 10000, current: 2000, expected: 4516.129, status: 'BEHIND' },
  { metric: 'ENGAGEMENT_RATE', target: 3, current: 3.25, expected: 3, status: 'ACHIEVED' },
  { metric: 'FOLLOWER_GROWTH', target: 50, current: null, expected: 22.5806, status: 'NO_DATA' },
];
const novemberGoals: GoalsProgressResponse['goals'] = [
  { metric: 'POSTS', target: 8, current: 9, expected: 8, status: 'ACHIEVED' },
];

function setup({
  role = 'MANAGER',
  goals = saved,
  progressHandler = (req: MockRequest) => {
    const month = req.query.get('month') ?? '2026-12';
    return json(progress(month, month === '2026-12' ? decemberGoals : novemberGoals));
  },
}: {
  role?: LocationRole;
  goals?: GoalsResponse;
  progressHandler?: (req: MockRequest) => Response;
} = {}) {
  const loc = location(LOCATION_A, 'Clínica Alfa', role);
  let current = goals;
  return mockApi({
    [`GET ${base}`]: () => json(loc),
    'GET /locations': () =>
      json({ items: [loc], page: 1, pageSize: 50, total: 1 } satisfies Paginated<LocationDto>),
    [`GET ${base}/members`]: () => json([]),
    'GET /users': () => json({ items: [], page: 1, pageSize: 100, total: 0 }),
    [`GET ${base}/social-accounts`]: () => json([instagram]),
    [`GET ${base}/goals`]: () => json(current),
    [`PUT ${base}/goals`]: (req) => {
      const body = req.body as Pick<GoalsResponse, 'goals' | 'alerts'>;
      current = { ...body, updatedAt: '2026-12-14T15:00:00.000Z', updatedBy: 'Ana Souza' };
      return json(current);
    },
    [`GET ${base}/goals/progress`]: progressHandler,
  });
}

const goalsSection = () => screen.findByRole('region', { name: 'Metas e alertas' });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
  signIn('MEMBER');
  toast.success.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Configurações: metas e alertas', () => {
  it('[MTA-01.1] mostra as metas salvas e os padrões dos alertas', async () => {
    setup();
    renderApp(SETTINGS);
    const section = within(await goalsSection());

    expect(await section.findByLabelText('Posts publicados')).toHaveValue('8');
    expect(section.getByLabelText('Alcance')).toHaveValue('10.000');
    expect(section.getByLabelText('Taxa de engajamento (%)')).toHaveValue('');
    expect(section.getByLabelText('Novos seguidores')).toHaveValue('');
    expect(section.getByLabelText('Alcance')).toHaveAccessibleDescription('De 1 a 100.000.000.');
    expect(section.getByRole('switch', { name: 'Sem posts agendados' })).toBeChecked();
    expect(section.getByRole('switch', { name: 'Queda de engajamento' })).toBeChecked();
    expect(section.getByRole('switch', { name: 'Metas abaixo do ritmo' })).toBeChecked();
    expect(section.getByLabelText('Dias à frente')).toHaveValue(5);
    expect(section.getByLabelText('Queda mínima (%)')).toHaveValue(30);
    expect(section.getByText('Alterado em 10/12/2026 por Ana Souza.')).toBeInTheDocument();
  });

  it('[MTA-01.1] [MTA-03.5] MANAGER define, remove e salva metas e alertas num PUT só', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    renderApp(SETTINGS);
    const section = within(await goalsSection());

    await user.type(await section.findByLabelText('Taxa de engajamento (%)'), '3,5');
    await user.click(section.getByRole('button', { name: 'Remover a meta de Alcance' }));
    await user.click(section.getByRole('switch', { name: 'Metas abaixo do ritmo' }));
    const days = section.getByLabelText('Dias à frente');
    await user.clear(days);
    await user.type(days, '7');
    await user.click(section.getByRole('button', { name: 'Salvar metas e alertas' }));

    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
      goals: [
        { metric: 'POSTS', target: 8 },
        { metric: 'ENGAGEMENT_RATE', target: 3.5 },
      ],
      alerts: { ...ALERT_DEFAULTS, noPostsDays: 7, goalsBehindEnabled: false },
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Metas e alertas salvos.'));
    expect(await section.findByLabelText('Taxa de engajamento (%)')).toHaveValue('3,5');
    expect(section.getByLabelText('Alcance')).toHaveValue('');
  });

  it('[MTA-01.1] [MTA-03.5] valores fora dos limites mostram o erro no campo e não salvam', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ goals: empty });
    renderApp(SETTINGS);
    const section = within(await goalsSection());

    await user.type(await section.findByLabelText('Posts publicados'), '1001');
    await user.type(section.getByLabelText('Taxa de engajamento (%)'), '3,555');
    await user.type(section.getByLabelText('Novos seguidores'), 'muitos');
    const drop = section.getByLabelText('Queda mínima (%)');
    await user.clear(drop);
    await user.type(drop, '95');
    await user.click(section.getByRole('button', { name: 'Salvar metas e alertas' }));

    expect(await section.findByText('Use um valor de 1 a 1.000.')).toBeInTheDocument();
    expect(section.getByText('Use até 2 casas decimais.')).toBeInTheDocument();
    expect(section.getByText('Digite um número.')).toBeInTheDocument();
    expect(section.getByText('Use um número inteiro de 10 a 90%.')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('[MTA-04.1] EDITOR vê metas e alertas só para leitura', async () => {
    setup({ role: 'EDITOR' });
    renderApp(SETTINGS);
    const section = within(await goalsSection());

    expect(await section.findByLabelText('Posts publicados')).toBeDisabled();
    expect(section.getByRole('switch', { name: 'Sem posts agendados' })).toBeDisabled();
    expect(section.queryByRole('button', { name: 'Salvar metas e alertas' })).not.toBeInTheDocument();
    expect(section.queryByRole('button', { name: /Remover/ })).not.toBeInTheDocument();
    expect(section.getByText('Só quem gerencia os relatórios altera metas e alertas.')).toBeInTheDocument();
  });

  it('[MTA-01.1] seção sem violações do axe', async () => {
    setup();
    const { container } = renderApp(SETTINGS);
    await within(await goalsSection()).findByLabelText('Posts publicados');

    const { violations } = await axe(container, AXE_OPTIONS);
    expect(violations).toEqual([]);
  });
});

describe('Estatísticas: cartão "Metas do mês"', () => {
  it('[MTA-02.2] mostra barra, atual de meta, esperado e situação em texto de cada meta', async () => {
    const { calls } = setup();
    renderApp(STATISTICS);

    const card = within(await screen.findByRole('region', { name: 'Metas do mês' }));
    expect(await card.findByTestId('goal-POSTS-value')).toHaveTextContent('5 de 8');
    expect(card.getByTestId('goal-POSTS-status')).toHaveTextContent('No ritmo');
    expect(card.getByTestId('goal-REACH-status')).toHaveTextContent('Abaixo do ritmo');
    expect(card.getByTestId('goal-ENGAGEMENT_RATE-value')).toHaveTextContent('3,25% de 3%');
    expect(card.getByTestId('goal-ENGAGEMENT_RATE-status')).toHaveTextContent('Atingida');
    expect(card.getByTestId('goal-FOLLOWER_GROWTH-value')).toHaveTextContent('— de 50');
    expect(card.getByTestId('goal-FOLLOWER_GROWTH-status')).toHaveTextContent('Sem dados');
    expect(card.getByTestId('goal-REACH')).toHaveTextContent('Esperado até hoje: 4.516,13');
    expect(card.getByTestId('goal-REACH-expected')).toBeInTheDocument();
    // A taxa não acumula: o esperado é a própria meta, sem marca.
    expect(card.queryByTestId('goal-ENGAGEMENT_RATE-expected')).not.toBeInTheDocument();
    expect(card.getByRole('progressbar', { name: 'Alcance' })).toHaveAttribute(
      'aria-valuetext',
      '2.000 de 10.000',
    );
    expect(card.getByRole('link', { name: 'Editar metas' })).toHaveAttribute(
      'href',
      `/l/${LOCATION_A}/configuracoes#metas`,
    );
    expect(calls.find((c) => c.path === `${base}/goals/progress`)?.query.get('month')).toBe('2026-12');
  });

  it('[MTA-02.2] escolhe o mês atual ou um dos 12 anteriores, independente do período da barra', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    renderApp(STATISTICS);
    const card = within(await screen.findByRole('region', { name: 'Metas do mês' }));
    const select = await card.findByLabelText('Mês das metas');

    expect(within(select).getAllByRole('option')).toHaveLength(13);
    expect(within(select).getAllByRole('option')[0]).toHaveTextContent('dezembro de 2026 (até hoje)');
    expect(within(select).getAllByRole('option')[12]).toHaveTextContent('dezembro de 2025');

    await user.selectOptions(select, '2026-11');
    await waitFor(() => expect(card.getByTestId('goal-POSTS-value')).toHaveTextContent('9 de 8'));
    expect(card.getByTestId('goal-POSTS-status')).toHaveTextContent('Atingida');
    expect(card.queryByTestId('goal-POSTS-expected')).not.toBeInTheDocument();
    const months = calls.filter((c) => c.path === `${base}/goals/progress`).map((c) => c.query.get('month'));
    expect(months).toEqual(['2026-12', '2026-11']);
    expect(calls.filter((c) => c.path === `${base}/goals/progress`).every((c) => !c.query.has('from'))).toBe(
      true,
    );
  });

  it('[MTA-02.2] carregando e erro com "Tentar de novo"', async () => {
    const user = userEvent.setup();
    let fail = true;
    setup({
      progressHandler: () =>
        fail ? apiError(500, 'INTERNAL', 'Erro no servidor') : json(progress('2026-12', decemberGoals)),
    });
    renderApp(STATISTICS);
    const card = within(await screen.findByRole('region', { name: 'Metas do mês' }));

    expect(await card.findByText('Erro no servidor')).toBeInTheDocument();
    fail = false;
    await user.click(card.getByRole('button', { name: /Tentar de novo/ }));
    expect(await card.findByTestId('goal-POSTS-value')).toHaveTextContent('5 de 8');
  });

  it('[MTA-02.2] [MTA-04.1] sem metas, convida quem gerencia relatórios a definir', async () => {
    setup({ progressHandler: () => json(progress('2026-12', [])) });
    renderApp(STATISTICS);
    const card = within(await screen.findByRole('region', { name: 'Metas do mês' }));

    expect(await card.findByText('Nenhuma meta definida')).toBeInTheDocument();
    expect(card.getByRole('link', { name: 'Definir metas' })).toHaveAttribute(
      'href',
      `/l/${LOCATION_A}/configuracoes#metas`,
    );
    expect(card.queryByLabelText('Mês das metas')).not.toBeInTheDocument();
  });

  it('[MTA-02.2] [MTA-04.1] sem metas, o cartão some para quem não gerencia; com metas, sem "Editar metas"', async () => {
    const { calls } = setup({ role: 'VIEWER', progressHandler: () => json(progress('2026-12', [])) });
    renderApp(STATISTICS);

    await waitFor(() => expect(calls.some((c) => c.path === `${base}/goals/progress`)).toBe(true));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Metas do mês' })).not.toBeInTheDocument(),
    );
  });

  it('[MTA-04.1] VIEWER vê o progresso sem o link "Editar metas"', async () => {
    setup({ role: 'VIEWER' });
    renderApp(STATISTICS);
    const card = within(await screen.findByRole('region', { name: 'Metas do mês' }));

    expect(await card.findByTestId('goal-POSTS-value')).toHaveTextContent('5 de 8');
    expect(card.queryByRole('link', { name: 'Editar metas' })).not.toBeInTheDocument();
  });

  it('[MTA-02.2] cartão sem violações do axe', async () => {
    setup();
    renderApp(STATISTICS);
    const region = await screen.findByRole('region', { name: 'Metas do mês' });
    await within(region).findByTestId('goal-POSTS-value');

    const { violations } = await axe(region, AXE_OPTIONS);
    expect(violations).toEqual([]);
  });
});

describe('helpers das metas', () => {
  it('[MTA-02.2] meses do seletor: o atual e os 12 anteriores, atravessando o ano', () => {
    const months = goalMonths('2026-02-10');
    expect(months).toHaveLength(13);
    expect(months[0]).toBe('2026-02');
    expect(months[2]).toBe('2025-12');
    expect(months[12]).toBe('2025-02');
  });

  it('[MTA-01.1] lê o campo em pt-BR: milhar com ponto nos inteiros, vírgula na taxa', () => {
    expect(parseGoalTarget('REACH', '10.000')).toBe(10000);
    expect(parseGoalTarget('POSTS', ' 8 ')).toBe(8);
    expect(parseGoalTarget('POSTS', '8,5')).toBeNull();
    expect(parseGoalTarget('ENGAGEMENT_RATE', '3,5')).toBe(3.5);
    expect(parseGoalTarget('ENGAGEMENT_RATE', '3.25')).toBe(3.25);
    expect(parseGoalTarget('ENGAGEMENT_RATE', 'abc')).toBeNull();
  });
});
