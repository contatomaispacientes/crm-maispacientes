import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { focusManager } from '@tanstack/react-query';
import { axe } from 'vitest-axe';
import type {
  CalendarItem,
  CalendarResponse,
  IntegrationStatus,
  LocationDto,
  Paginated,
  SocialAccountDto,
} from '@crmsociais/shared';
import { json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const base = `/locations/${LOCATION_A}`;
const CALENDAR = `/l/${LOCATION_A}/calendario`;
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
const accounts = [
  account(ACCOUNT_IG, 'INSTAGRAM', 'Dra. Alfa'),
  account(ACCOUNT_FB, 'FACEBOOK', 'Página Alfa'),
];

let seq = 0;
function item(overrides: Partial<CalendarItem> = {}): CalendarItem {
  seq += 1;
  return {
    seriesId: null,
    queueId: null,
    approvalStatus: 'NONE',
    id: `10000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    status: 'SCHEDULED',
    at: '2026-12-14T17:30:00.000Z',
    isPlanned: false,
    captionPreview: `Post ${seq}`,
    thumbnail: null,
    mediaCount: 0,
    targets: [
      {
        id: `t-${seq}`,
        accountId: ACCOUNT_IG,
        platform: 'INSTAGRAM',
        status: 'SCHEDULED',
        holdReason: null,
        failureReason: null,
      },
    ],
    conflict: false,
    reschedulable: true,
    ...overrides,
  };
}

/** 14:30 em São Paulo; o post com problema: um destino falhou e há conflito de horário. */
const problem = (): CalendarItem =>
  item({
    at: '2026-12-14T17:30:00.000Z',
    captionPreview: 'Dica de saúde para o verão',
    thumbnail: { url: 'http://media.test/a.jpg', kind: 'IMAGE' },
    mediaCount: 2,
    targets: [
      {
        id: 'ig',
        accountId: ACCOUNT_IG,
        platform: 'INSTAGRAM',
        status: 'SCHEDULED',
        holdReason: null,
        failureReason: null,
      },
      {
        id: 'fb',
        accountId: ACCOUNT_FB,
        platform: 'FACEBOOK',
        status: 'FAILED',
        holdReason: null,
        failureReason: 'CONTENT_REJECTED',
      },
    ],
    status: 'PARTIALLY_FAILED',
    conflict: true,
  });

const response = (items: CalendarItem[], extra: Partial<CalendarResponse> = {}): CalendarResponse => ({
  timezone: 'America/Sao_Paulo',
  items,
  truncated: false,
  days: [],
  ...extra,
});

const noAttention: IntegrationStatus = {
  counts: { ACTIVE: 2, NEEDS_REAUTH: 0, DISCONNECTED: 0 },
  actionRequired: [],
};

function setup({
  timezone = 'America/Sao_Paulo',
  calendar,
}: {
  timezone?: string;
  calendar: (req: MockRequest) => CalendarResponse;
}) {
  const loc = { ...location(LOCATION_A, 'Clínica Alfa'), timezone };
  return mockApi({
    [`GET ${base}`]: () => json(loc),
    'GET /locations': () =>
      json({ items: [loc], page: 1, pageSize: 50, total: 1 } satisfies Paginated<LocationDto>),
    [`GET ${base}/social-accounts`]: () => json(accounts),
    [`GET ${base}/integration-status`]: () => json(noAttention),
    [`GET ${base}/posts/calendar`]: (req) => json(calendar(req)),
  });
}

const calendarCalls = (calls: MockRequest[]) =>
  calls.filter((call) => call.path === `${base}/posts/calendar`);

const cell = (name: string | RegExp) => screen.getByRole('gridcell', { name });
const linkIn = (element: HTMLElement, name: RegExp) => within(element).getByRole('link', { name });
const preview = () => screen.queryByRole('list', { name: 'Status por conta' });

async function expectNoAxeViolations() {
  // O contraste depende do CSS, que o jsdom não calcula; fica no teste de contraste dos tokens.
  const { violations } = await axe(document.body, { rules: { 'color-contrast': { enabled: false } } });
  expect(violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html.slice(0, 120)) }))).toEqual([]);
}

const originalTz = process.env.TZ;

beforeEach(() => {
  // Só o relógio é falso: os timers (espera da prévia) continuam reais.
  vi.useFakeTimers({ toFake: ['Date'] });
  // Segunda-feira, 14/12/2026, 12:00 em São Paulo.
  vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
  signIn('OWNER');
});
afterEach(() => {
  vi.useRealTimers();
  process.env.TZ = originalTz;
  focusManager.setFocused(undefined);
});

describe('calendário: visão Mês', () => {
  it('[CMP-01.1] Mês mostra 6 semanas a partir do domingo e consulta a grade inteira', async () => {
    const { calls } = setup({ calendar: () => response([]) });
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);

    const grid = await screen.findByRole('grid', { name: 'Posts do mês' });
    const headers = within(grid)
      .getAllByRole('columnheader')
      .map((header) => header.textContent);
    expect(headers).toEqual(['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']);
    const cells = within(grid).getAllByRole('gridcell');
    expect(cells).toHaveLength(42);
    expect(cells[0]).toHaveAccessibleName('Domingo, 29/11/2026');
    expect(cells[41]).toHaveAccessibleName('Sábado, 09/01/2027');
    expect(cell('Segunda-feira, 14/12/2026')).toHaveAttribute('aria-current', 'date');

    await waitFor(() => expect(calendarCalls(calls).length).toBeGreaterThan(0));
    expect(Object.fromEntries(calendarCalls(calls).at(-1)!.query)).toEqual({
      from: '2026-11-29',
      to: '2027-01-09',
    });
    expect(await screen.findByText('Nenhum post neste período.')).toBeInTheDocument();
  });

  it('[CMP-01.3] Mês posiciona o post pelo dia no fuso da sub-conta, com o navegador em outro fuso', async () => {
    // Navegador em Tóquio: 01:30 UTC do dia 15 é dia 15 lá, mas 22:30 do dia 14 em São Paulo.
    process.env.TZ = 'Asia/Tokyo';
    expect(new Date('2026-12-15T01:30:00.000Z').getDate()).toBe(15);
    const late = item({ at: '2026-12-15T01:30:00.000Z', captionPreview: 'Post da noite' });
    setup({ calendar: () => response([late], { days: [{ date: '2026-12-14', count: 1 }] }) });
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);

    await screen.findByText('Post da noite');
    const day14 = cell('Segunda-feira, 14/12/2026, 1 post');
    expect(linkIn(day14, /Post da noite/)).toHaveTextContent('22:30');
    expect(within(cell('Terça-feira, 15/12/2026')).queryByRole('link')).not.toBeInTheDocument();
  });

  it('[CMP-02.3] com mais de 3 posts no dia, mostra 3 e um "+N" que abre o dia inteiro', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 5 }, (_, index) =>
      item({ at: `2026-12-17T1${index}:00:00.000Z`, captionPreview: `Post do dia ${index + 1}` }),
    );
    setup({ calendar: () => response(many, { days: [{ date: '2026-12-17', count: 5 }] }) });
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);

    await screen.findByText('Post do dia 1');
    const day = cell('Quinta-feira, 17/12/2026, 5 posts');
    expect(within(day).getAllByRole('link')).toHaveLength(3);
    expect(within(day).queryByText('Post do dia 4')).not.toBeInTheDocument();

    await user.click(
      within(day).getByRole('button', { name: 'Ver mais 2 posts de Quinta-feira, 17/12/2026' }),
    );
    const popover = await screen.findByRole('dialog', { name: 'Quinta-feira, 17/12/2026' });
    const links = within(popover).getAllByRole('link');
    expect(links).toHaveLength(5);
    expect(links.map((link) => link.textContent)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Post do dia 4'),
        expect.stringContaining('Post do dia 5'),
      ]),
    );
  });

  it('[CMP-02.4] a contagem de cada dia vem de `days`, mesmo com menos itens na resposta', async () => {
    setup({
      calendar: () =>
        response([item({ at: '2026-12-16T12:00:00.000Z', captionPreview: 'Um dos sete' })], {
          days: [
            { date: '2026-12-16', count: 7 },
            { date: '2026-12-18', count: 2 },
          ],
        }),
    });
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);

    await screen.findByText('Um dos sete');
    expect(within(cell('Quarta-feira, 16/12/2026, 7 posts')).getByText('7 posts')).toBeInTheDocument();
    expect(within(cell('Sexta-feira, 18/12/2026, 2 posts')).getByText('2 posts')).toBeInTheDocument();
    expect(within(cell('Sábado, 19/12/2026')).queryByText(/post/)).not.toBeInTheDocument();
  });
});

describe('calendário: Semana e Dia', () => {
  it('[CMP-01.2] a grade vai de 00:00 a 23:45 em linhas de 15 min e põe o post das 14:30 na linha certa', async () => {
    // Sub-conta em Nova York: 19:30 UTC são 14:30 lá (16:30 em São Paulo).
    setup({
      timezone: 'America/New_York',
      calendar: () =>
        response([item({ at: '2026-12-14T19:30:00.000Z', captionPreview: 'Às duas e meia' })], {
          timezone: 'America/New_York',
        }),
    });
    renderApp(`${CALENDAR}?visao=semana&data=2026-12-14`);

    const grid = await screen.findByRole('grid', { name: 'Posts da semana' });
    await screen.findByText('Às duas e meia');
    const rowHeaders = within(grid).getAllByRole('rowheader');
    expect(rowHeaders).toHaveLength(96);
    expect(rowHeaders[0]).toHaveTextContent('00:00');
    expect(rowHeaders[95]).toHaveTextContent('23:45');
    expect(grid.textContent).not.toMatch(/\b(AM|PM)\b/);

    const row = grid.querySelector<HTMLElement>('[data-time="14:30"]')!;
    const card = linkIn(row, /Às duas e meia/);
    expect(card.closest('[role="gridcell"]')).toHaveAccessibleName('Segunda-feira, 14/12/2026, 14:30');
    expect(card).toHaveTextContent('14:30');
  });

  it('[CMP-01.2] o Dia usa a mesma grade, com a linha do "agora" no dia de hoje', async () => {
    setup({ calendar: () => response([item({ captionPreview: 'Post de hoje' })]) });
    renderApp(`${CALENDAR}?visao=dia&data=2026-12-14`);

    const grid = await screen.findByRole('grid', { name: 'Posts de Segunda-feira, 14/12/2026' });
    await screen.findByText('Post de hoje');
    expect(within(grid).getAllByRole('gridcell')).toHaveLength(96);
    // Agora são 12:00 em São Paulo.
    expect(grid.querySelector('[data-time="12:00"] [data-now-line]')).not.toBeNull();
    expect(grid.querySelectorAll('[data-now-line]')).toHaveLength(1);
  });

  it('[CMP-02.4] a Semana mostra a contagem de `days` no cabeçalho de cada dia', async () => {
    const one = item();
    setup({
      calendar: () =>
        response([one], {
          days: [
            { date: '2026-12-14', count: 4 },
            { date: '2026-12-19', count: 1 },
          ],
        }),
    });
    renderApp(`${CALENDAR}?visao=semana&data=2026-12-14`);

    await screen.findByText(one.captionPreview);
    expect(
      screen.getByRole('columnheader', { name: 'Segunda-feira, 14/12/2026, 4 posts' }),
    ).toHaveTextContent('4 posts');
    expect(screen.getByRole('columnheader', { name: 'Sábado, 19/12/2026, 1 post' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Domingo, 13/12/2026' })).toBeInTheDocument();
  });
});

describe('calendário: card do post', () => {
  it('[CMP-02.1] o card mostra hora, legenda, miniatura e o status de cada destino em texto', async () => {
    setup({ calendar: () => response([problem()]) });
    renderApp(`${CALENDAR}?visao=semana&data=2026-12-14`);

    const card = await screen.findByRole('link', { name: /Dica de saúde para o verão/ });
    expect(card).toHaveTextContent('14:30');
    expect(card).toHaveAttribute('href', expect.stringMatching(new RegExp(`^/l/${LOCATION_A}/posts/`)));
    expect(within(card).getByText('Dra. Alfa: Agendado')).toBeInTheDocument();
    expect(within(card).getByText('Página Alfa: Falhou')).toBeInTheDocument();
    expect(card.querySelector('img')).toHaveAttribute('src', 'http://media.test/a.jpg');
  });

  it('[CMP-02.2] destino com falha ou retido é destacado com o texto do problema, não só cor', async () => {
    const held = item({
      at: '2026-12-15T13:00:00.000Z',
      captionPreview: 'Retido por conta',
      status: 'ON_HOLD',
      targets: [
        {
          id: 'held',
          accountId: ACCOUNT_IG,
          platform: 'INSTAGRAM',
          status: 'ON_HOLD',
          holdReason: 'ACCOUNT_NEEDS_REAUTH',
          failureReason: null,
        },
      ],
    });
    const overdue = item({
      at: '2026-12-16T13:00:00.000Z',
      captionPreview: 'Horário passou',
      status: 'ON_HOLD',
      targets: [
        {
          id: 'late',
          accountId: ACCOUNT_IG,
          platform: 'INSTAGRAM',
          status: 'ON_HOLD',
          holdReason: 'OVERDUE',
          failureReason: null,
        },
      ],
    });
    setup({ calendar: () => response([problem(), held, overdue]) });
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);

    expect(await screen.findByRole('link', { name: /Dica de saúde/ })).toHaveTextContent('1 falhou');
    expect(screen.getByRole('link', { name: /Retido por conta/ })).toHaveTextContent('Retido: reconectar');
    expect(screen.getByRole('link', { name: /Horário passou/ })).toHaveTextContent('Retido: horário passou');
  });

  it('[CMP-02.5] posts em conflito de horário são marcados no calendário', async () => {
    const calm = item({ at: '2026-12-15T13:00:00.000Z', captionPreview: 'Sem conflito' });
    setup({ calendar: () => response([problem(), calm]) });
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);

    expect(await screen.findByRole('link', { name: /Dica de saúde/ })).toHaveTextContent(
      'Conflito de horário',
    );
    expect(screen.getByRole('link', { name: /Sem conflito/ })).not.toHaveTextContent('Conflito');
  });

  it('[CMP-02.1] rascunho no dia pretendido aparece tracejado e com "Rascunho"', async () => {
    const draft = item({
      status: 'DRAFT',
      isPlanned: true,
      at: '2026-12-16T12:00:00.000Z',
      captionPreview: 'Ideia de post',
      targets: [
        {
          id: 'd',
          accountId: ACCOUNT_IG,
          platform: 'INSTAGRAM',
          status: 'DRAFT',
          holdReason: null,
          failureReason: null,
        },
      ],
    });
    setup({ calendar: () => response([draft]) });
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);

    const card = await screen.findByRole('link', { name: /Ideia de post/ });
    expect(card).toHaveTextContent('Rascunho');
    expect(card).toHaveClass('border-dashed');
    expect(within(card).getByText('Dra. Alfa: Rascunho')).toBeInTheDocument();
  });

  it('[CMP-02.6] a prévia abre no hover com legenda, mídia e o status de cada destino', async () => {
    const user = userEvent.setup();
    setup({ calendar: () => response([problem()]) });
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);

    const card = await screen.findByRole('link', { name: /Dica de saúde/ });
    expect(preview()).not.toBeInTheDocument();
    await user.hover(card);
    const targets = await screen.findByRole('list', { name: 'Status por conta' });
    const box = targets.parentElement!;
    expect(within(box).getByText('Dica de saúde para o verão')).toBeInTheDocument();
    expect(within(box).getByText('14/12/2026 14:30')).toBeInTheDocument();
    expect(within(box).getByText('+1 mídia')).toBeInTheDocument();
    expect(within(targets).getByText('Dra. Alfa')).toBeInTheDocument();
    expect(within(targets).getByText('Agendado')).toBeInTheDocument();
    expect(within(targets).getByText('Falhou')).toBeInTheDocument();
    expect(within(targets).getByText('A rede recusou o conteúdo.')).toBeInTheDocument();

    await user.unhover(card);
    await waitFor(() => expect(preview()).not.toBeInTheDocument());
  });

  it('[CMP-02.6] a prévia abre no foco do teclado e o Esc fecha', async () => {
    const user = userEvent.setup();
    setup({ calendar: () => response([problem()]) });
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);

    await screen.findByRole('link', { name: /Dica de saúde/ });
    const day = cell(/^Segunda-feira, 14\/12\/2026/);
    act(() => day.focus());
    await user.keyboard('{Enter}');
    const card = linkIn(day, /Dica de saúde/);
    expect(card).toHaveFocus();
    expect(await screen.findByRole('list', { name: 'Status por conta' })).toBeInTheDocument();

    // O primeiro Esc só fecha a prévia; o segundo volta para a célula do dia.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(preview()).not.toBeInTheDocument());
    expect(card).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(day).toHaveFocus();
  });
});

describe('calendário: teclado', () => {
  it('[CMP-NF2] no Mês, as setas mudam de dia e o Enter entra no card e abre o post', async () => {
    const user = userEvent.setup();
    const post = problem();
    setup({ calendar: () => response([post]) });
    const { router } = renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);
    await screen.findByRole('link', { name: /Dica de saúde/ });

    // Tabindex móvel: só a célula de hoje entra no Tab.
    const today = cell(/^Segunda-feira, 14\/12\/2026/);
    expect(today).toHaveAttribute('tabindex', '0');
    expect(cell('Terça-feira, 15/12/2026')).toHaveAttribute('tabindex', '-1');

    act(() => today.focus());
    await user.keyboard('{ArrowRight}');
    expect(cell('Terça-feira, 15/12/2026')).toHaveFocus();
    expect(cell('Terça-feira, 15/12/2026')).toHaveAttribute('tabindex', '0');
    expect(today).toHaveAttribute('tabindex', '-1');
    await user.keyboard('{ArrowDown}');
    expect(cell('Terça-feira, 22/12/2026')).toHaveFocus();
    await user.keyboard('{ArrowUp}{ArrowLeft}');
    expect(today).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(linkIn(today, /Dica de saúde/)).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/posts/${post.id}`));
  });

  it('[CMP-NF2] na Semana, as setas mudam de horário e de dia e o Enter abre o post', async () => {
    const user = userEvent.setup();
    const post = problem();
    setup({ calendar: () => response([post]) });
    const { router } = renderApp(`${CALENDAR}?visao=semana&data=2026-12-14`);
    await screen.findByRole('link', { name: /Dica de saúde/ });

    // O foco começa no primeiro post de hoje.
    const start = cell('Segunda-feira, 14/12/2026, 14:30');
    expect(start).toHaveAttribute('tabindex', '0');
    act(() => start.focus());
    await user.keyboard('{ArrowDown}');
    expect(cell('Segunda-feira, 14/12/2026, 14:45')).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(cell('Terça-feira, 15/12/2026, 14:45')).toHaveFocus();
    await user.keyboard('{PageUp}');
    expect(cell('Terça-feira, 15/12/2026, 13:45')).toHaveFocus();
    await user.keyboard('{PageDown}{ArrowLeft}{ArrowUp}');
    expect(start).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(linkIn(start, /Dica de saúde/)).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/posts/${post.id}`));
  });
});

describe('calendário: dados e acessibilidade', () => {
  it('[CMP-02.4] com `truncated`, avisa que há posts demais e pede filtros', async () => {
    setup({ calendar: () => response([item()], { truncated: true }) });
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);
    expect(
      await screen.findByText('Há mais de 2.000 posts neste período. Use os filtros.'),
    ).toBeInTheDocument();
  });

  it('[CMP-01.1] o calendário consulta de novo a cada 60 s e ao voltar o foco', async () => {
    const { calls } = setup({ calendar: () => response([item()]) });
    const { client } = renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);
    await waitFor(() => expect(calendarCalls(calls)).toHaveLength(1));

    const [query] = client.getQueryCache().findAll({ queryKey: ['posts', LOCATION_A, 'calendar'] });
    expect(query?.options).toMatchObject({ refetchInterval: 60_000, refetchOnWindowFocus: true });

    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(calendarCalls(calls)).toHaveLength(2));
  });

  it('[CMP-NF2] axe sem violações no Mês, com o "+N" aberto e com a prévia', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 4 }, (_, index) =>
      item({ at: `2026-12-17T1${index}:00:00.000Z`, captionPreview: `Post do dia ${index + 1}` }),
    );
    setup({ calendar: () => response([problem(), ...many], { days: [{ date: '2026-12-17', count: 4 }] }) });
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);
    const card = await screen.findByRole('link', { name: /Dica de saúde/ });
    await expectNoAxeViolations();

    await user.hover(card);
    await screen.findByRole('list', { name: 'Status por conta' });
    await expectNoAxeViolations();
    await user.unhover(card);

    await user.click(screen.getByRole('button', { name: /^Ver mais 1 post/ }));
    await screen.findByRole('dialog', { name: 'Quinta-feira, 17/12/2026' });
    await expectNoAxeViolations();
  });

  it('[CMP-NF2] axe sem violações na Semana e no Dia', async () => {
    const user = userEvent.setup();
    setup({ calendar: () => response([problem()]) });
    renderApp(`${CALENDAR}?visao=semana&data=2026-12-14`);
    await screen.findByRole('link', { name: /Dica de saúde/ });
    await expectNoAxeViolations();

    await user.click(
      within(screen.getByRole('group', { name: 'Visão' })).getByRole('button', { name: 'Dia' }),
    );
    await screen.findByRole('grid', { name: 'Posts de Segunda-feira, 14/12/2026' });
    await expectNoAxeViolations();
  });
});
