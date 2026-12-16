import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import { localDate } from '@crmsociais/shared';
import type {
  ApprovalLinkList,
  ApprovalLinkSummary,
  ApprovalMode,
  CalendarItem,
  CalendarResponse,
  LocationRole,
  PostSummary,
} from '@crmsociais/shared';
import { json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, renderWithClient, signIn } from '@/test/render';
import { ListView } from '@/features/posts/calendar/list-view';
import { nextMonthPeriod } from '../approval-links-page';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const base = `/locations/${LOCATION_A}`;
const URL_LINKS = `/l/${LOCATION_A}/aprovacoes`;
const ACCOUNT_IG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const loc = (role: LocationRole, approvalMode: ApprovalMode) => ({
  ...location(LOCATION_A, 'Clínica Alfa', role),
  approvalMode,
});

const link = (over: Partial<ApprovalLinkSummary> = {}): ApprovalLinkSummary => ({
  id: 'l1',
  clientName: 'Dr. Paulo',
  fromDate: '2027-01-01',
  toDate: '2027-01-31',
  tokenHint: 'x9Qa',
  expiresAt: '2026-12-22T15:00:00.000Z',
  revokedAt: null,
  status: 'ACTIVE',
  lastViewedAt: '2026-12-16T12:30:00.000Z',
  createdBy: { name: 'Ana Souza' },
  createdAt: '2026-12-15T15:00:00.000Z',
  counts: { approved: 4, pending: 2, changesRequested: 1 },
  ...over,
});
const list = (items: ApprovalLinkSummary[]): ApprovalLinkList => ({
  items,
  page: 1,
  pageSize: 20,
  total: items.length,
});

type Handlers = Record<string, (req: MockRequest) => Response | Promise<Response>>;
function setupLinks(
  role: LocationRole,
  mode: ApprovalMode,
  links: () => ApprovalLinkSummary[],
  extra: Handlers = {},
) {
  signIn('MEMBER');
  return mockApi({
    [`GET ${base}`]: () => json(loc(role, mode)),
    [`GET ${base}/approval-links`]: () => json(list(links())),
    ...extra,
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('links de aprovação', () => {
  it('[APR-03.8] lista cliente, período, validade, situação, última visita e contagens', async () => {
    setupLinks('VIEWER', 'CLIENT', () => [
      link(),
      link({ id: 'l2', clientName: null, status: 'REVOKED', lastViewedAt: null }),
    ]);
    renderApp(URL_LINKS);

    const table = await screen.findByRole('table', { name: 'Links de aprovação da sub-conta' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('Dr. Paulo');
    expect(rows[0]).toHaveTextContent('…x9Qa');
    expect(rows[0]).toHaveTextContent('01/01/2027 a 31/01/2027');
    expect(rows[0]).toHaveTextContent('22/12/2026 12:00');
    expect(rows[0]).toHaveTextContent('Ativo');
    expect(rows[0]).toHaveTextContent('16/12/2026 09:30');
    expect(rows[0]).toHaveTextContent('4 aprovados · 2 pendentes · 1 com ajuste');
    expect(rows[1]).toHaveTextContent('Sem nome');
    expect(rows[1]).toHaveTextContent('Revogado');
    expect(rows[1]).toHaveTextContent('Ainda não aberto');
    // VIEWER só vê: sem criar nem revogar.
    expect(screen.queryByRole('button', { name: 'Novo link' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Revogar/ })).not.toBeInTheDocument();
  });

  it('[APR-03.1] [APR-03.2] cria o link do próximo mês e mostra a URL uma vez, com copiar', async () => {
    let links: ApprovalLinkSummary[] = [];
    const URL_FULL = 'http://app.test/aprovar#abc.def.segredo-x9Qa';
    const { calls } = setupLinks('MANAGER', 'CLIENT', () => links, {
      [`POST ${base}/approval-links`]: () => {
        links = [link()];
        return json({ link: link(), url: URL_FULL }, 201);
      },
    });
    const user = userEvent.setup();
    renderApp(URL_LINKS);

    await user.click(await screen.findByRole('button', { name: 'Novo link' }));
    const dialog = await screen.findByRole('dialog');
    await user.clear(within(dialog).getByLabelText('De'));
    await user.click(within(dialog).getByRole('button', { name: 'Próximo mês' }));
    await user.type(within(dialog).getByLabelText('Nome de quem aprova (opcional)'), 'Dr. Paulo');
    const validity = within(dialog).getByLabelText('Validade em dias');
    await user.clear(validity);
    await user.type(validity, '10');
    await user.click(within(dialog).getByRole('button', { name: 'Criar link' }));

    const field = await within(dialog).findByLabelText('Link de aprovação');
    expect(field).toHaveValue(URL_FULL);
    const body = calls.find((c) => c.method === 'POST')?.body as Record<string, unknown>;
    expect(body).toEqual({
      ...nextMonthPeriod(localDate(Date.now(), 'America/Sao_Paulo')),
      clientName: 'Dr. Paulo',
      expiresInDays: 10,
      includePosts: true,
    });

    await user.click(within(dialog).getByRole('button', { name: 'Copiar' }));
    expect(await navigator.clipboard.readText()).toBe(URL_FULL);
    expect(within(dialog).getByRole('button', { name: 'Copiado' })).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Concluir' }));
    await screen.findByRole('table', { name: 'Links de aprovação da sub-conta' });
    expect(screen.queryByText(URL_FULL)).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue(URL_FULL)).not.toBeInTheDocument();
  });

  it('[APR-03.1] período acima de 62 dias é recusado na tela', async () => {
    const { calls } = setupLinks('MANAGER', 'INTERNAL_AND_CLIENT', () => []);
    const user = userEvent.setup();
    renderApp(URL_LINKS);

    await user.click((await screen.findAllByRole('button', { name: 'Novo link' }))[0]!);
    const dialog = await screen.findByRole('dialog');
    const from = within(dialog).getByLabelText('De');
    const to = within(dialog).getByLabelText('Até');
    await user.clear(from);
    await user.type(from, '2027-01-01');
    await user.clear(to);
    await user.type(to, '2027-03-15');
    await user.click(within(dialog).getByRole('button', { name: 'Criar link' }));

    expect(await within(dialog).findByText('O período pode ter no máximo 62 dias.')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('[APR-03.8] revoga um link depois de confirmar', async () => {
    let links = [link()];
    const { calls } = setupLinks('MANAGER', 'CLIENT', () => links, {
      [`POST ${base}/approval-links/l1/revoke`]: () => {
        links = [link({ status: 'REVOKED', revokedAt: '2026-12-15T16:00:00.000Z' })];
        return json(links[0]);
      },
    });
    const user = userEvent.setup();
    renderApp(URL_LINKS);

    await user.click(await screen.findByRole('button', { name: /Revogar/ }));
    expect(calls.some((c) => c.path.endsWith('/revoke'))).toBe(false);
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Revogar' }));

    expect(await screen.findByText('Revogado')).toBeInTheDocument();
    expect(calls.filter((c) => c.path.endsWith('/revoke'))).toHaveLength(1);
  });

  it('[APR-03.1] sem modo de cliente não há "Novo link" e aparece o aviso', async () => {
    setupLinks('MANAGER', 'INTERNAL', () => []);
    renderApp(URL_LINKS);

    expect(await screen.findByText(/não pede aprovação do cliente/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Novo link' })).not.toBeInTheDocument();
  });

  it('[APR-03.8] página de links sem violações de acessibilidade', async () => {
    setupLinks('MANAGER', 'CLIENT', () => [link()]);
    const { container } = renderApp(URL_LINKS);
    await screen.findByRole('table', { name: 'Links de aprovação da sub-conta' });
    const { violations } = await axe(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((v) => v.id)).toEqual([]);
  });

  it('[APR-03.1] atalho "próximo mês" cobre o mês seguinte inteiro', () => {
    expect(nextMonthPeriod('2026-12-15')).toEqual({ fromDate: '2027-01-01', toDate: '2027-01-31' });
    expect(nextMonthPeriod('2027-01-31')).toEqual({ fromDate: '2027-02-01', toDate: '2027-02-28' });
    expect(nextMonthPeriod('2026-11-02')).toEqual({ fromDate: '2026-12-01', toDate: '2026-12-31' });
  });
});

describe('modo de aprovação nas configurações', () => {
  beforeEach(() => signIn('MEMBER'));

  it('[APR-01.1] MANAGER troca o modo e o PUT leva só o modo', async () => {
    let mode: ApprovalMode = 'NONE';
    const { calls } = mockApi({
      [`GET ${base}`]: () => json(loc('MANAGER', mode)),
      [`GET ${base}/members`]: () => json([]),
      [`PUT ${base}/approval-mode`]: (req) => {
        mode = (req.body as { mode: ApprovalMode }).mode;
        return json(loc('MANAGER', mode));
      },
    });
    const user = userEvent.setup();
    renderApp(`/l/${LOCATION_A}/configuracoes`);

    const section = await screen.findByRole('region', { name: 'Aprovação' });
    expect(within(section).getByRole('radio', { name: /Sem aprovação/ })).toBeChecked();
    expect(within(section).getByRole('button', { name: 'Salvar modo' })).toBeDisabled();
    await user.click(within(section).getByRole('radio', { name: /^Cliente/ }));
    await user.click(within(section).getByRole('button', { name: 'Salvar modo' }));

    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ mode: 'CLIENT' }));
  });

  it('[APR-01.1] EDITOR vê o modo, mas não altera', async () => {
    mockApi({
      [`GET ${base}`]: () => json(loc('EDITOR', 'INTERNAL')),
      [`GET ${base}/members`]: () => json([]),
    });
    renderApp(`/l/${LOCATION_A}/configuracoes`);

    const section = await screen.findByRole('region', { name: 'Aprovação' });
    expect(within(section).getByRole('radio', { name: /^Interna(?! e)/ })).toBeChecked();
    expect(within(section).getByRole('radio', { name: /^Interna(?! e)/ })).toBeDisabled();
    expect(within(section).queryByRole('button', { name: 'Salvar modo' })).not.toBeInTheDocument();
  });
});

describe('selos e filtros de aprovação no calendário', () => {
  const calendarItem = (over: Partial<CalendarItem> = {}): CalendarItem => ({
    seriesId: null,
    queueId: null,
    id: '10000000-0000-4000-8000-000000000001',
    status: 'SCHEDULED',
    at: '2026-12-14T17:30:00.000Z',
    isPlanned: false,
    captionPreview: 'Dica de saúde',
    thumbnail: null,
    mediaCount: 0,
    targets: [
      {
        id: 't1',
        accountId: ACCOUNT_IG,
        platform: 'INSTAGRAM',
        status: 'SCHEDULED',
        holdReason: null,
        failureReason: null,
      },
    ],
    conflict: false,
    reschedulable: true,
    approvalStatus: 'PENDING_CLIENT',
    ...over,
  });
  const response = (items: CalendarItem[]): CalendarResponse => ({
    timezone: 'America/Sao_Paulo',
    items,
    truncated: false,
    days: [],
  });

  function setupCalendar(mode: ApprovalMode, items: CalendarItem[]) {
    signIn('MEMBER');
    return mockApi({
      [`GET ${base}`]: () => json(loc('MANAGER', mode)),
      'GET /locations': () => json({ items: [loc('MANAGER', mode)], page: 1, pageSize: 50, total: 1 }),
      [`GET ${base}/social-accounts`]: () => json([]),
      [`GET ${base}/integration-status`]: () =>
        json({ counts: { ACTIVE: 0, NEEDS_REAUTH: 0, DISCONNECTED: 0 }, actionRequired: [] }),
      [`GET ${base}/posts/calendar`]: () => json(response(items)),
    });
  }

  it('[APR-02.5] card do mês mostra o selo e o destino retido por aprovação', async () => {
    setupCalendar('CLIENT', [
      calendarItem(),
      calendarItem({
        id: '10000000-0000-4000-8000-000000000002',
        captionPreview: 'Retido',
        approvalStatus: 'PENDING_INTERNAL',
        status: 'ON_HOLD',
        targets: [
          {
            id: 't2',
            accountId: ACCOUNT_IG,
            platform: 'INSTAGRAM',
            status: 'ON_HOLD',
            holdReason: 'APPROVAL_PENDING',
            failureReason: null,
          },
        ],
      }),
    ]);
    renderApp(`/l/${LOCATION_A}/calendario?visao=mes&data=2026-12-14`);

    const first = await screen.findByRole('link', { name: /Dica de saúde/ });
    expect(within(first).getByText('Aguardando cliente')).toBeInTheDocument();
    const held = screen.getByRole('link', { name: /Retido/ });
    expect(within(held).getByText('Aguardando aprovação')).toBeInTheDocument();
    expect(within(held).getByText('Retido: aguardando aprovação')).toBeInTheDocument();
    expect(within(held).queryByText('Retido: reconectar')).not.toBeInTheDocument();
  });

  it('[APR-02.5] filtro "Ajuste pedido" vai para a URL e para a consulta', async () => {
    const { calls } = setupCalendar('INTERNAL', [calendarItem({ approvalStatus: 'CHANGES_REQUESTED' })]);
    const user = userEvent.setup();
    const { router } = renderApp(`/l/${LOCATION_A}/calendario?visao=mes&data=2026-12-14`);

    const select = await screen.findByLabelText('Aprovação');
    expect(within(select).getByRole('option', { name: 'Aguardando aprovação' })).toBeInTheDocument();
    await user.selectOptions(select, 'CHANGES_REQUESTED');

    await waitFor(() => expect(router.state.location.search).toContain('aprovacao=CHANGES_REQUESTED'));
    await waitFor(() =>
      expect(
        calls.some(
          (c) => c.path === `${base}/posts/calendar` && c.query.get('approval') === 'CHANGES_REQUESTED',
        ),
      ).toBe(true),
    );
  });

  it('[APR-01.2] sem aprovação na sub-conta, o filtro não aparece', async () => {
    setupCalendar('NONE', [calendarItem({ approvalStatus: 'NONE' })]);
    renderApp(`/l/${LOCATION_A}/calendario?visao=mes&data=2026-12-14`);

    await screen.findByRole('link', { name: /Dica de saúde/ });
    expect(screen.queryByLabelText('Aprovação')).not.toBeInTheDocument();
  });

  it('[APR-02.5] a Lista mostra o selo de aprovação ao lado do status', () => {
    const summary: PostSummary = {
      id: 'p1',
      status: 'SCHEDULED',
      scheduledAt: '2026-12-14T21:05:00.000Z',
      plannedAt: null,
      captionPreview: 'Post da lista',
      thumbnailAssetId: null,
      thumbnail: null,
      mediaCount: 0,
      targets: [{ id: 't1', accountId: ACCOUNT_IG, platform: 'INSTAGRAM', status: 'SCHEDULED' }],
      createdBy: { id: 'u1', name: 'Ana' },
      updatedAt: '2026-12-10T12:00:00.000Z',
      seriesId: null,
      queueId: null,
      approvalStatus: 'CHANGES_REQUESTED',
    };
    renderWithClient(
      <ListView
        posts={[summary, { ...summary, id: 'p2', approvalStatus: 'APPROVED' }]}
        timeZone="America/Sao_Paulo"
        accounts={new Map()}
      />,
    );
    expect(screen.getByText('Ajuste pedido')).toBeInTheDocument();
    expect(screen.getByText('Aprovado')).toBeInTheDocument();
  });
});
