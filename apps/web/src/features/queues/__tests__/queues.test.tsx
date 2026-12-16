import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import {
  QUEUE_ERROR_MESSAGES,
  type IntegrationStatus,
  type LocationDto,
  type LocationRole,
  type Paginated,
  type QueueDetail,
  type QueueItemSummary,
  type QueuePlanResponse,
  type QueueSummary,
} from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const base = `/locations/${LOCATION_A}`;
const QUEUE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ITEM_1 = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
const ITEM_2 = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2';
const ITEM_3 = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd3';
const POST_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const LIST = `/l/${LOCATION_A}/filas`;
const PAGE = `/l/${LOCATION_A}/filas/${QUEUE_ID}`;

const noAttention: IntegrationStatus = {
  counts: { ACTIVE: 1, NEEDS_REAUTH: 0, DISCONNECTED: 0 },
  actionRequired: [],
};

const summary = (overrides: Partial<QueueSummary> = {}): QueueSummary => ({
  id: QUEUE_ID,
  name: 'Dicas de saúde',
  slots: [
    { weekday: 1, time: '09:00' },
    { weekday: 3, time: '18:30' },
  ],
  recycle: true,
  minRepeatDays: 30,
  prioritizeNew: true,
  itemCount: 3,
  // 08/01/2027 12:00 UTC = 09:00 em São Paulo.
  nextAt: '2027-01-08T12:00:00.000Z',
  state: 'ACTIVE',
  pausedAt: null,
  createdAt: '2026-12-01T12:00:00.000Z',
  updatedAt: '2026-12-01T12:00:00.000Z',
  ...overrides,
});

const item = (id: string, position: number, overrides: Partial<QueueItemSummary> = {}): QueueItemSummary => ({
  id,
  position,
  captionPreview: `Legenda do item ${position + 1}`,
  thumbnail: null,
  platforms: ['INSTAGRAM'],
  useCount: 0,
  lastUsedAt: null,
  exhausted: false,
  createdAt: '2026-12-01T12:00:00.000Z',
  updatedAt: '2026-12-01T12:00:00.000Z',
  ...overrides,
});

const detail = (overrides: Partial<QueueDetail> = {}): QueueDetail => ({
  ...summary(),
  items: [
    item(ITEM_1, 0, {
      useCount: 2,
      lastUsedAt: '2026-12-10T12:00:00.000Z',
      platforms: ['INSTAGRAM', 'FACEBOOK'],
    }),
    item(ITEM_2, 1),
    item(ITEM_3, 2, { useCount: 1, exhausted: true }),
  ],
  ...overrides,
});

const plan: QueuePlanResponse = {
  timezone: 'America/Sao_Paulo',
  weeks: [
    {
      start: '2026-12-21',
      slots: [
        {
          at: '2026-12-21T12:00:00.000Z',
          state: 'FILLED',
          post: { id: POST_ID, excerpt: 'Beba água no verão', platforms: ['INSTAGRAM'], status: 'SCHEDULED' },
        },
        { at: '2026-12-23T21:30:00.000Z', state: 'SKIPPED' },
      ],
    },
    { start: '2026-12-28', slots: [{ at: '2026-12-28T12:00:00.000Z', state: 'EMPTY' }] },
    { start: '2027-01-04', slots: [] },
    { start: '2027-01-11', slots: [] },
  ],
};

const noContent = () => new Response(null, { status: 204 });

function setup({
  role = 'MANAGER',
  queues = [summary()],
  queue = detail(),
  extra = {},
}: {
  role?: LocationRole;
  queues?: QueueSummary[];
  queue?: QueueDetail;
  extra?: Parameters<typeof mockApi>[0];
} = {}) {
  if (role !== 'MANAGER') signIn('MEMBER');
  const loc = location(LOCATION_A, 'Clínica Alfa', role);
  return mockApi({
    [`GET ${base}`]: () => json(loc),
    'GET /locations': () =>
      json({ items: [loc], page: 1, pageSize: 50, total: 1 } satisfies Paginated<LocationDto>),
    [`GET ${base}/social-accounts`]: () => json([]),
    [`GET ${base}/integration-status`]: () => json(noAttention),
    [`GET ${base}/queues`]: () => json({ items: queues }),
    [`GET ${base}/queues/${QUEUE_ID}`]: () => json(queue),
    [`GET ${base}/queues/${QUEUE_ID}/plan`]: () => json(plan),
    ...extra,
  });
}

const callsTo = (calls: MockRequest[], method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path);

const itemsSection = () => screen.findByRole('region', { name: 'Itens' });
const itemRows = async () =>
  Array.from(
    within(await itemsSection()).getByRole('list', { name: 'Itens da fila, na ordem' }).children,
  ) as HTMLElement[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-16T15:00:00.000Z'));
  signIn('OWNER');
  toast.success.mockReset();
  toast.error.mockReset();
  toast.info.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Lista de filas (FIL-01.2)', () => {
  it('[FIL-01.2] mostra nome, itens, publicações por semana, próxima publicação no fuso e situação', async () => {
    setup({
      queues: [
        summary(),
        summary({
          id: ITEM_1,
          name: 'Depoimentos',
          state: 'PAUSED',
          nextAt: null,
          slots: [{ weekday: 5, time: '10:00' }],
        }),
        summary({ id: ITEM_2, name: 'Clínica', state: 'NO_ITEMS_AVAILABLE', itemCount: 0 }),
      ],
    });
    const { container } = renderApp(LIST);

    const table = await screen.findByRole('table', { name: 'Filas da sub-conta' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(4);
    expect(within(rows[1]!).getByRole('link', { name: 'Dicas de saúde' })).toHaveAttribute('href', PAGE);
    expect(within(rows[1]!).getByText('3')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('2 publicações por semana')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('08/01/2027 09:00')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Ativa')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('1 publicação por semana')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('Nenhuma')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('Pausada')).toBeInTheDocument();
    expect(within(rows[3]!).getByText('Sem itens disponíveis')).toBeInTheDocument();
    const { violations } = await axe(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations).toEqual([]);
  });

  it('[FIL-01.2] sem filas mostra o vazio com "Nova fila"', async () => {
    setup({ queues: [] });
    renderApp(LIST);
    expect(await screen.findByRole('heading', { name: 'Nenhuma fila ainda' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Nova fila' })).toHaveLength(2);
  });

  it.each<LocationRole>(['EDITOR', 'VIEWER'])('[FIL-01.2] %s vê a lista, sem "Nova fila"', async (role) => {
    setup({ role });
    renderApp(LIST);
    expect(await screen.findByRole('link', { name: 'Dicas de saúde' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nova fila' })).not.toBeInTheDocument();
  });
});

describe('Nova fila (FIL-01.1)', () => {
  it('[FIL-01.1] cria com nome, horários em ordem e as regras, e abre a tela da fila', async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      extra: {
        [`POST ${base}/queues`]: (req) => json({ ...detail(), ...(req.body as object), id: QUEUE_ID }),
      },
    });
    const { router } = renderApp(LIST);

    await user.click(await screen.findByRole('button', { name: 'Nova fila' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nova fila' });
    expect(within(dialog).getByText('1 publicação por semana')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Nome'), 'Dicas de saúde');
    // O primeiro horário vira quarta 18:30; o novo fica segunda 09:00 (vai para o começo ao salvar).
    await user.selectOptions(within(dialog).getByLabelText('Dia do horário 1'), '3');
    fireEvent.change(within(dialog).getByLabelText('Hora do horário 1'), { target: { value: '18:30' } });
    await user.click(within(dialog).getByRole('button', { name: 'Adicionar horário' }));
    expect(within(dialog).getByText('2 publicações por semana')).toBeInTheDocument();
    await user.click(within(dialog).getByLabelText('Reciclar posts já publicados'));
    const days = within(dialog).getByLabelText('Intervalo mínimo entre repetições (dias)');
    await user.clear(days);
    await user.type(days, '45');
    await user.click(within(dialog).getByRole('button', { name: 'Criar fila' }));

    await waitFor(() => expect(router.state.location.pathname).toBe(PAGE));
    const [create] = callsTo(calls, 'POST', `${base}/queues`);
    expect(create!.body).toEqual({
      name: 'Dicas de saúde',
      slots: [
        { weekday: 1, time: '09:00' },
        { weekday: 3, time: '18:30' },
      ],
      recycle: false,
      minRepeatDays: 45,
      prioritizeNew: true,
    });
  });

  it('[FIL-01.1] horário repetido, intervalo fora de 7–365 e nome vazio não saem para a api', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    renderApp(LIST);

    await user.click(await screen.findByRole('button', { name: 'Nova fila' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nova fila' });
    await user.click(within(dialog).getByRole('button', { name: 'Adicionar horário' }));
    const days = within(dialog).getByLabelText('Intervalo mínimo entre repetições (dias)');
    await user.clear(days);
    await user.type(days, '3');
    await user.click(within(dialog).getByRole('button', { name: 'Criar fila' }));

    expect(await within(dialog).findByText('Este horário já está na lista.')).toBeInTheDocument();
    expect(within(dialog).getByText('Dê um nome à fila.')).toBeInTheDocument();
    expect(within(dialog).getByText('Use de 7 a 365 dias.')).toBeInTheDocument();
    expect(callsTo(calls, 'POST', `${base}/queues`)).toHaveLength(0);

    // Com um horário só, não dá para remover o último.
    await user.click(within(dialog).getByRole('button', { name: 'Remover horário 2' }));
    expect(within(dialog).getByRole('button', { name: 'Remover horário 1' })).toBeDisabled();
  });

  it('[FIL-01.1] nome repetido mostra a mensagem do shared no campo', async () => {
    const user = userEvent.setup();
    setup({ extra: { [`POST ${base}/queues`]: () => apiError(409, 'QUEUE_NAME_TAKEN') } });
    renderApp(LIST);

    await user.click(await screen.findByRole('button', { name: 'Nova fila' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nova fila' });
    await user.type(within(dialog).getByLabelText('Nome'), 'Dicas de saúde');
    await user.click(within(dialog).getByRole('button', { name: 'Criar fila' }));

    expect(await within(dialog).findByText(QUEUE_ERROR_MESSAGES.QUEUE_NAME_TAKEN)).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Nome')).toHaveAttribute('aria-invalid', 'true');
  });

  it('[FIL-01.1] limite de filas mostra a mensagem do shared', async () => {
    const user = userEvent.setup();
    setup({ extra: { [`POST ${base}/queues`]: () => apiError(409, 'QUEUE_LIMIT_REACHED') } });
    renderApp(LIST);

    await user.click(await screen.findByRole('button', { name: 'Nova fila' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nova fila' });
    await user.type(within(dialog).getByLabelText('Nome'), 'Mais uma');
    await user.click(within(dialog).getByRole('button', { name: 'Criar fila' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      QUEUE_ERROR_MESSAGES.QUEUE_LIMIT_REACHED,
    );
  });
});

describe('Tela da fila: configuração (FIL-01.1, FIL-01.4, FIL-01.5)', () => {
  it('[FIL-01.1] mostra a configuração e salva só o que mudou', async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      extra: {
        [`PATCH ${base}/queues/${QUEUE_ID}`]: (req) =>
          json({ ...detail(), ...(req.body as object), updatedAt: '2026-12-16T15:00:00.000Z' }),
      },
    });
    renderApp(PAGE);

    const settings = await screen.findByRole('region', { name: 'Configuração' });
    expect(within(settings).getByLabelText('Nome')).toHaveValue('Dicas de saúde');
    expect(within(settings).getByLabelText('Dia do horário 2')).toHaveValue('3');
    expect(within(settings).getByLabelText('Hora do horário 2')).toHaveValue('18:30');
    expect(within(settings).getByText('2 publicações por semana')).toBeInTheDocument();
    expect(within(settings).getByLabelText('Priorizar posts novos')).toBeChecked();

    await user.click(within(settings).getByRole('button', { name: 'Remover horário 1' }));
    expect(within(settings).getByText('1 publicação por semana')).toBeInTheDocument();
    await user.click(within(settings).getByLabelText('Priorizar posts novos'));
    await user.click(within(settings).getByRole('button', { name: 'Salvar configuração' }));

    await waitFor(() => expect(callsTo(calls, 'PATCH', `${base}/queues/${QUEUE_ID}`)).toHaveLength(1));
    expect(callsTo(calls, 'PATCH', `${base}/queues/${QUEUE_ID}`)[0]!.body).toEqual({
      slots: [{ weekday: 3, time: '18:30' }],
      prioritizeNew: false,
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('[FIL-01.4] pausar e retomar chamam as rotas e trocam o botão', async () => {
    const user = userEvent.setup();
    const paused = detail({ state: 'PAUSED', pausedAt: '2026-12-16T15:00:00.000Z' });
    const { calls } = setup({
      extra: {
        [`POST ${base}/queues/${QUEUE_ID}/pause`]: () => json(paused),
        [`POST ${base}/queues/${QUEUE_ID}/resume`]: () => json(detail()),
      },
    });
    renderApp(PAGE);

    await user.click(await screen.findByRole('button', { name: 'Pausar' }));
    expect(await screen.findByRole('button', { name: 'Retomar' })).toBeInTheDocument();
    expect(screen.getByText('Pausada')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retomar' }));
    expect(await screen.findByRole('button', { name: 'Pausar' })).toBeInTheDocument();
    expect(callsTo(calls, 'POST', `${base}/queues/${QUEUE_ID}/pause`)).toHaveLength(1);
    expect(callsTo(calls, 'POST', `${base}/queues/${QUEUE_ID}/resume`)).toHaveLength(1);
  });

  it('[FIL-01.5] apagar pede confirmação com os posts futuros que saem e volta para a lista', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ extra: { [`DELETE ${base}/queues/${QUEUE_ID}`]: noContent } });
    const { router } = renderApp(PAGE);

    await screen.findByText('Beba água no verão');
    await user.click(screen.getByRole('button', { name: 'Apagar fila' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Apagar a fila “Dicas de saúde”?' });
    expect(dialog).toHaveTextContent('Até 1 post futuro da fila que ninguém mexeu sai do calendário');
    expect(callsTo(calls, 'DELETE', `${base}/queues/${QUEUE_ID}`)).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Apagar fila' }));

    await waitFor(() => expect(router.state.location.pathname).toBe(LIST));
    expect(callsTo(calls, 'DELETE', `${base}/queues/${QUEUE_ID}`)).toHaveLength(1);
  });
});

describe('Tela da fila: itens (FIL-02.4, FIL-02.5)', () => {
  it('[FIL-02.5] cada item mostra trecho, redes, usos, último uso no fuso e "Esgotado"', async () => {
    setup();
    renderApp(PAGE);

    const rows = await itemRows();
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByText('Legenda do item 1')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('Instagram')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('Facebook')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('Usado 2 vezes')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('10/12/2026 09:00')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Nunca usado')).toBeInTheDocument();
    expect(within(rows[1]!).queryByText('Esgotado')).not.toBeInTheDocument();
    expect(within(rows[2]!).getByText('Usado 1 vez')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('Esgotado')).toBeInTheDocument();
  });

  it('[FIL-02.4] reordena pelos botões Subir e Descer, com a lista inteira', async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      extra: {
        [`PUT ${base}/queues/${QUEUE_ID}/items/order`]: (req) => {
          const ids = (req.body as { itemIds: string[] }).itemIds;
          const byId = new Map(detail().items.map((i) => [i.id, i]));
          return json(detail({ items: ids.map((id, position) => ({ ...byId.get(id)!, position })) }));
        },
      },
    });
    renderApp(PAGE);

    await itemRows();
    expect(screen.getByRole('button', { name: 'Subir item 1' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Descer item 3' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Descer item 1' }));

    await waitFor(() =>
      expect(callsTo(calls, 'PUT', `${base}/queues/${QUEUE_ID}/items/order`)).toHaveLength(1),
    );
    expect(callsTo(calls, 'PUT', `${base}/queues/${QUEUE_ID}/items/order`)[0]!.body).toEqual({
      itemIds: [ITEM_2, ITEM_1, ITEM_3],
    });
    await waitFor(async () =>
      expect(within((await itemRows())[0]!).getByText('Legenda do item 2')).toBeInTheDocument(),
    );

    await user.click(screen.getByRole('button', { name: 'Subir item 3' }));
    await waitFor(() =>
      expect(callsTo(calls, 'PUT', `${base}/queues/${QUEUE_ID}/items/order`)).toHaveLength(2),
    );
    expect(callsTo(calls, 'PUT', `${base}/queues/${QUEUE_ID}/items/order`)[1]!.body).toEqual({
      itemIds: [ITEM_2, ITEM_3, ITEM_1],
    });
  });

  it('[FIL-02.4] remover pede confirmação e chama o DELETE do item', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ extra: { [`DELETE ${base}/queues/${QUEUE_ID}/items/${ITEM_2}`]: noContent } });
    renderApp(PAGE);

    await itemRows();
    await user.click(screen.getByRole('button', { name: 'Remover item 2' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Remover este item da fila?' });
    expect(within(dialog).getByText('Legenda do item 2')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Remover item' }));

    await waitFor(() =>
      expect(callsTo(calls, 'DELETE', `${base}/queues/${QUEUE_ID}/items/${ITEM_2}`)).toHaveLength(1),
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('[FIL-02.4] "Editar" e "Adicionar post" levam ao composer do item e ao composer em modo fila', async () => {
    setup();
    renderApp(PAGE);

    await itemRows();
    expect(screen.getByRole('link', { name: 'Editar item 1' })).toHaveAttribute(
      'href',
      `/l/${LOCATION_A}/filas/${QUEUE_ID}/itens/${ITEM_1}`,
    );
    expect(screen.getByRole('link', { name: 'Adicionar post' })).toHaveAttribute(
      'href',
      `/l/${LOCATION_A}/posts/novo?fila=${QUEUE_ID}`,
    );
  });

  it.each<LocationRole>(['EDITOR', 'VIEWER'])(
    '[FIL-02.4] [FIL-01.4] %s só vê: sem pausar, apagar, salvar, reordenar, editar nem remover',
    async (role) => {
      setup({ role });
      renderApp(PAGE);

      await itemRows();
      for (const name of ['Pausar', 'Apagar fila', 'Salvar configuração', 'Subir item 2', 'Descer item 1']) {
        expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
      }
      expect(screen.queryByRole('button', { name: 'Remover item 1' })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Editar item 1' })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Adicionar post' })).not.toBeInTheDocument();
      const settings = screen.getByRole('region', { name: 'Configuração' });
      expect(within(settings).getByLabelText('Nome')).toBeDisabled();
    },
  );
});

describe('Tela da fila: próximas 4 semanas (FIL-04.1)', () => {
  it('[FIL-04.1] semana a semana, com preenchido (link e situação), pulado e vazio', async () => {
    setup();
    const { container } = renderApp(PAGE);

    const section = await screen.findByRole('region', { name: 'Próximas 4 semanas' });
    const week1 = await within(section).findByRole('region', { name: 'Semana de 21/12/2026' });
    expect(within(week1).getByText('Seg 21/12 09:00')).toBeInTheDocument();
    expect(within(week1).getByRole('link', { name: 'Beba água no verão' })).toHaveAttribute(
      'href',
      `/l/${LOCATION_A}/posts/${POST_ID}`,
    );
    expect(within(week1).getByText('Agendado')).toBeInTheDocument();
    expect(within(week1).getByText('Qua 23/12 18:30')).toBeInTheDocument();
    expect(within(week1).getByText('Pulado')).toBeInTheDocument();

    const week2 = within(section).getByRole('region', { name: 'Semana de 28/12/2026' });
    expect(within(week2).getByText('Vazio: nenhum item disponível')).toBeInTheDocument();
    expect(within(section).getByRole('region', { name: 'Semana de 04/01/2027' })).toHaveTextContent(
      'Nenhum horário nesta semana.',
    );
    const { violations } = await axe(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations).toEqual([]);
  });

  it('[FIL-04.1] fila que não existe mais mostra o erro do shared', async () => {
    setup({ extra: { [`GET ${base}/queues/${QUEUE_ID}`]: () => apiError(404, 'QUEUE_NOT_FOUND') } });
    renderApp(PAGE);
    expect(await screen.findByRole('heading', { name: 'Fila não encontrada' })).toBeInTheDocument();
    expect(screen.getByText(QUEUE_ERROR_MESSAGES.QUEUE_NOT_FOUND)).toBeInTheDocument();
  });
});
