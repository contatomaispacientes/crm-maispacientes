import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AgencyOverviewItem, AgencyOverviewResponse, KpiValue } from '@crmsociais/shared';
import { json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, LOCATION_B, location, renderApp, signIn } from '@/test/render';

const LOCATION_C = '33333333-3333-4333-8333-333333333333';
const PAGE = '/agencia/visao-geral';

const kpi = (value: number | null, deltaPct: number | null = null): KpiValue => ({
  value,
  previous: null,
  deltaPct,
});

const item = (
  locationId: string,
  name: string,
  values: { posts: number; reach: number | null; engagement: number | null; rate: number | null },
  alerts: Partial<AgencyOverviewItem['alerts']> = {},
  timezone = 'America/Sao_Paulo',
): AgencyOverviewItem => ({
  locationId,
  name,
  timezone,
  kpis: {
    posts: kpi(values.posts, 25),
    reach: kpi(values.reach, -10),
    engagement: kpi(values.engagement),
    engagementRate: kpi(values.rate),
  },
  alerts: { noScheduled: false, needsReauth: 0, staleMetrics: false, ...alerts },
});

const ITEMS = [
  item(LOCATION_A, 'Clínica Beta', { posts: 12, reach: 5000, engagement: 300, rate: 0.06 }),
  item(
    LOCATION_B,
    'Clínica Alfa',
    { posts: 3, reach: null, engagement: null, rate: null },
    { noScheduled: true, needsReauth: 2, staleMetrics: true },
  ),
  item(
    LOCATION_C,
    'Clínica Gama',
    { posts: 7, reach: 9000, engagement: 180, rate: 0.02 },
    { needsReauth: 1 },
    'America/Manaus',
  ),
];

function mockOverview(items = ITEMS) {
  return mockApi({
    'GET /agency/overview': ({ query }: MockRequest) =>
      json({
        range: { from: '2026-11-15', to: '2026-12-14', previousFrom: '2026-10-16', previousTo: '2026-11-14' },
        items: query.get('preset') === '7' ? items.slice(0, 1) : items,
      } satisfies AgencyOverviewResponse),
    [`GET /locations/${LOCATION_B}`]: () => json(location(LOCATION_B, 'Clínica Alfa')),
  });
}

/** Nomes das sub-contas na ordem em que aparecem. */
async function rowNames() {
  const table = await screen.findByRole('table', { name: 'Sub-contas com indicadores do período' });
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getByRole('link').textContent);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-15T02:00:00.000Z'));
  signIn('OWNER');
});
afterEach(() => vi.useRealTimers());

describe('visão da agência', () => {
  it('[REL-01.1] mostra publicados, alcance, engajamento e taxa com a variação; ausente é "—"', async () => {
    mockOverview();
    renderApp(PAGE);

    const beta = await screen.findByTestId(`overview-row-${LOCATION_A}`);
    expect(within(beta).getByText('12')).toBeInTheDocument();
    expect(within(beta).getByText('5.000')).toBeInTheDocument();
    expect(within(beta).getByText('6,0%')).toBeInTheDocument();
    expect(within(beta).getByText('+25,0%')).toHaveClass('text-success');
    expect(within(beta).getByText('−10,0%')).toHaveClass('text-destructive');
    expect(within(beta).getByText('Nenhum')).toBeInTheDocument();

    const alfa = screen.getByTestId(`overview-row-${LOCATION_B}`);
    // Alcance, engajamento e taxa ausentes, e a variação sem base do engajamento.
    expect(within(alfa).getAllByText('—').length).toBeGreaterThanOrEqual(3);
  });

  it('[REL-01.2] o período começa em 30 dias e troca para 7 e 90 na API e na URL', async () => {
    const { calls } = mockOverview();
    const user = userEvent.setup();
    const { router } = renderApp(PAGE);

    expect(await screen.findByRole('button', { name: '30 dias' })).toHaveAttribute('aria-pressed', 'true');
    await screen.findByTestId(`overview-row-${LOCATION_C}`);
    expect(calls.at(-1)?.query.get('preset')).toBe('30');

    await user.click(screen.getByRole('button', { name: '7 dias' }));
    await waitFor(() => expect(calls.at(-1)?.query.get('preset')).toBe('7'));
    expect(router.state.location.search).toBe('?periodo=7');
    await waitFor(() => expect(screen.queryByTestId(`overview-row-${LOCATION_C}`)).not.toBeInTheDocument());
  });

  it('[REL-01.3] selos de alerta: sem agendados, contas a reconectar e estatísticas paradas', async () => {
    mockOverview();
    renderApp(PAGE);

    const alfa = await screen.findByTestId(`overview-row-${LOCATION_B}`);
    expect(within(alfa).getByText('Sem posts agendados nos próximos 7 dias')).toBeInTheDocument();
    expect(within(alfa).getByText('2 contas precisam reconectar')).toBeInTheDocument();
    expect(within(alfa).getByText('Estatísticas paradas')).toBeInTheDocument();
    const gama = screen.getByTestId(`overview-row-${LOCATION_C}`);
    expect(within(gama).getByText('1 conta precisa reconectar')).toBeInTheDocument();
  });

  it('[REL-01.4] ordena por nome, publicados, alcance, taxa e alertas; ausente fica no fim', async () => {
    mockOverview();
    const user = userEvent.setup();
    renderApp(PAGE);

    expect(await rowNames()).toEqual(['Clínica Alfa', 'Clínica Beta', 'Clínica Gama']);

    await user.click(screen.getByRole('button', { name: 'Publicados' }));
    expect(await rowNames()).toEqual(['Clínica Beta', 'Clínica Gama', 'Clínica Alfa']);
    await user.click(screen.getByRole('button', { name: 'Publicados' }));
    expect(await rowNames()).toEqual(['Clínica Alfa', 'Clínica Gama', 'Clínica Beta']);

    await user.click(screen.getByRole('button', { name: 'Alcance' }));
    expect(await rowNames()).toEqual(['Clínica Gama', 'Clínica Beta', 'Clínica Alfa']);
    await user.click(screen.getByRole('button', { name: 'Alcance' }));
    expect(await rowNames()).toEqual(['Clínica Beta', 'Clínica Gama', 'Clínica Alfa']);

    await user.click(screen.getByRole('button', { name: 'Taxa de engajamento' }));
    expect(await rowNames()).toEqual(['Clínica Beta', 'Clínica Gama', 'Clínica Alfa']);
    expect(screen.getByRole('columnheader', { name: /Taxa de engajamento/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    );

    await user.click(screen.getByRole('button', { name: 'Alertas' }));
    expect(await rowNames()).toEqual(['Clínica Alfa', 'Clínica Gama', 'Clínica Beta']);

    await user.click(screen.getByRole('button', { name: 'Sub-conta' }));
    expect(await rowNames()).toEqual(['Clínica Alfa', 'Clínica Beta', 'Clínica Gama']);
  });

  it('[REL-01.4] "Só com alertas" esconde as sub-contas sem alerta', async () => {
    mockOverview();
    const user = userEvent.setup();
    const { router } = renderApp(PAGE);
    await screen.findByTestId(`overview-row-${LOCATION_A}`);

    await user.click(screen.getByRole('switch', { name: 'Só com alertas' }));

    expect(await rowNames()).toEqual(['Clínica Alfa', 'Clínica Gama']);
    expect(router.state.location.search).toBe('?alertas=1');
  });

  it('[REL-01.4] sem alertas, o filtro mostra que está tudo em dia', async () => {
    mockOverview(ITEMS.slice(0, 1));
    renderApp(`${PAGE}?alertas=1`);
    expect(await screen.findByText('Nenhuma sub-conta com alertas')).toBeInTheDocument();
  });

  it('[REL-01.5] o link abre as Estatísticas com o mesmo período, no fuso da sub-conta', async () => {
    mockOverview();
    renderApp(`${PAGE}?periodo=7`);
    await screen.findByTestId(`overview-row-${LOCATION_A}`);
    // 02:00 UTC de 15/12: ainda dia 14 em São Paulo.
    expect(screen.getByRole('link', { name: 'Clínica Beta' })).toHaveAttribute(
      'href',
      `/l/${LOCATION_A}/estatisticas?de=2026-12-08&ate=2026-12-14`,
    );
  });

  it('[REL-01.5] clicar na linha leva às Estatísticas da sub-conta', async () => {
    mockOverview();
    const user = userEvent.setup();
    const { router } = renderApp(PAGE);

    await user.click(await screen.findByText('2 contas precisam reconectar'));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_B}/estatisticas`));
    expect(router.state.location.search).toBe('?de=2026-11-15&ate=2026-12-14');
  });

  it('[REL-05.1] MEMBER também abre a visão (a API só devolve as suas sub-contas)', async () => {
    signIn('MEMBER');
    mockOverview(ITEMS.slice(0, 1));
    renderApp(PAGE);
    expect(await rowNames()).toEqual(['Clínica Beta']);
  });

  it('[REL-05.1] sem sub-contas acessíveis mostra o vazio', async () => {
    signIn('MEMBER');
    mockOverview([]);
    renderApp(PAGE);
    expect(await screen.findByText('Nenhuma sub-conta para mostrar')).toBeInTheDocument();
  });
});
