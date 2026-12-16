import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  CalendarItem,
  CalendarResponse,
  IntegrationStatus,
  LocationDto,
  LocationRole,
  Paginated,
  SocialAccountDto,
} from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const { toastError, toastSuccess } = vi.hoisted(() => ({ toastError: vi.fn(), toastSuccess: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: toastError, success: toastSuccess } }));

const base = `/locations/${LOCATION_A}`;
const CALENDAR = `/l/${LOCATION_A}/calendario`;
const ACCOUNT_IG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const POST_ID = '10000000-0000-4000-8000-000000000001';

const account: SocialAccountDto = {
  id: ACCOUNT_IG,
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
const noAttention: IntegrationStatus = {
  counts: { ACTIVE: 1, NEEDS_REAUTH: 0, DISCONNECTED: 0 },
  actionRequired: [],
};

function item(overrides: Partial<CalendarItem> = {}): CalendarItem {
  return {
    seriesId: null,
    queueId: null,
    approvalStatus: 'NONE',
    id: POST_ID,
    status: 'SCHEDULED',
    // Quarta, 16/12/2026, 09:30 em São Paulo.
    at: '2026-12-16T12:30:00.000Z',
    isPlanned: false,
    captionPreview: 'Post arrastável',
    thumbnail: null,
    mediaCount: 0,
    targets: [
      {
        id: 't-1',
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

function setup({
  role = 'MANAGER',
  items,
  schedule = () => null,
}: {
  role?: LocationRole;
  items: CalendarItem[];
  /** Resposta de erro do `schedule`; `null` aceita e move o item. */
  schedule?: (req: MockRequest) => Response | null;
}) {
  signIn('MEMBER');
  const loc = location(LOCATION_A, 'Clínica Alfa', role);
  let current = items;
  return mockApi({
    [`GET ${base}`]: () => json(loc),
    'GET /locations': () =>
      json({ items: [loc], page: 1, pageSize: 50, total: 1 } satisfies Paginated<LocationDto>),
    [`GET ${base}/social-accounts`]: () => json([account]),
    [`GET ${base}/integration-status`]: () => json(noAttention),
    [`GET ${base}/posts/conflicts`]: () => json([]),
    [`GET ${base}/posts/calendar`]: () =>
      json({
        timezone: 'America/Sao_Paulo',
        items: current,
        truncated: false,
        days: [],
      } satisfies CalendarResponse),
    [`POST ${base}/posts/${POST_ID}/schedule`]: (req) => {
      const error = schedule(req);
      if (error) return error;
      const { at } = req.body as { at: string };
      current = current.map((entry) => (entry.id === POST_ID ? { ...entry, at } : entry));
      return json({ id: POST_ID });
    },
  });
}

const scheduleCalls = (calls: MockRequest[]) =>
  calls.filter((call) => call.method === 'POST' && call.path.endsWith('/schedule'));
const cell = (name: string | RegExp) => screen.getByRole('gridcell', { name });
const card = () => screen.getByRole('link', { name: /Post arrastável/ });

/**
 * O jsdom não faz layout: cada célula (`data-cell="linha:coluna"`) ganha um retângulo de 100×20 na
 * sua posição e o card ocupa o canto da célula onde está. O @dnd-kit mede por aqui.
 */
function mockLayout() {
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const own = this.getAttribute('data-cell');
    const host = own ? this : this.closest('[data-cell]');
    if (!host) return rect(0, 0, 0, 0);
    const [row, col] = host.getAttribute('data-cell')!.split(':').map(Number) as [number, number];
    return own ? rect(col * 100, row * 20, 100, 20) : rect(col * 100 + 2, row * 20 + 2, 90, 10);
  });
}

/** Espaço pega, setas movem, espaço solta (sensor de teclado). */
async function dragByKeyboard(user: ReturnType<typeof userEvent.setup>, keys: string) {
  card().focus();
  await user.keyboard('[Space]');
  await waitFor(() => expect(card().closest('[data-dragging]')).not.toBeNull());
  await user.keyboard(keys);
  await user.keyboard('[Space]');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  // Segunda-feira, 14/12/2026, 12:00 em São Paulo.
  vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
  toastError.mockReset();
  toastSuccess.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('calendário: arrastar para reagendar', () => {
  it('[CMP-09.1] soltar em outro dia do Mês mantém 09:30 local, com anúncio em pt-BR', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ items: [item()] });
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);
    await screen.findByText('Post arrastável');
    mockLayout();

    await dragByKeyboard(user, '[ArrowRight]');

    await waitFor(() => expect(scheduleCalls(calls)).toHaveLength(1));
    expect(scheduleCalls(calls)[0]!.body).toEqual({ at: '2026-12-17T12:30:00.000Z' });
    expect(document.body).toHaveTextContent('Post solto em Quinta-feira, 17/12/2026.');
    await waitFor(() =>
      expect(within(cell(/^Quinta-feira, 17\/12\/2026/)).getByRole('link')).toHaveTextContent('09:30'),
    );
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(toastSuccess.mock.calls[0]![0]).toBe('Post movido para 17/12 às 09:30');
  });

  it('[CMP-09.2] soltar na grade da Semana às 16:45 do dia seguinte', async () => {
    const user = userEvent.setup();
    // Quarta, 16/12, 16:00 em São Paulo.
    const { calls } = setup({ items: [item({ at: '2026-12-16T19:00:00.000Z' })] });
    renderApp(`${CALENDAR}?visao=semana&data=2026-12-14`);
    await screen.findByText('Post arrastável');
    mockLayout();

    await dragByKeyboard(user, '[ArrowRight][ArrowDown][ArrowDown][ArrowDown]');

    await waitFor(() => expect(scheduleCalls(calls)).toHaveLength(1));
    expect(scheduleCalls(calls)[0]!.body).toEqual({ at: '2026-12-17T19:45:00.000Z' });
    expect(document.body).toHaveTextContent('Post solto em Quinta-feira, 17/12/2026, 16:45.');
  });

  it('[CMP-09.4] soltar no passado volta sem chamar a API', async () => {
    const user = userEvent.setup();
    // Hoje, 16:00; o domingo anterior (13/12) às 16:00 já passou.
    const { calls } = setup({ items: [item({ at: '2026-12-14T19:00:00.000Z' })] });
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);
    await screen.findByText('Post arrastável');
    mockLayout();

    await dragByKeyboard(user, '[ArrowLeft]');

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Escolha um horário no futuro.'));
    expect(scheduleCalls(calls)).toHaveLength(0);
    expect(within(cell(/^Segunda-feira, 14\/12\/2026/)).getByRole('link')).toHaveTextContent('16:00');
  });

  it.each([
    ['POST_LOCKED', 409, 'Parte do post já saiu para publicação e não pode mais mudar.'],
    ['POST_VALIDATION_FAILED', 422, 'O post não atende às regras de alguma rede. Confira os avisos.'],
  ])('[CMP-09.3][CMP-09.4] %s volta o card ao lugar e diz o motivo', async (code, status, message) => {
    const user = userEvent.setup();
    const { calls } = setup({ items: [item()], schedule: () => apiError(status, code) });
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);
    await screen.findByText('Post arrastável');
    mockLayout();

    await dragByKeyboard(user, '[ArrowRight]');

    await waitFor(() => expect(toastError).toHaveBeenCalledWith(message));
    expect(scheduleCalls(calls)).toHaveLength(1);
    await waitFor(() =>
      expect(within(cell(/^Quarta-feira, 16\/12\/2026/)).getByRole('link')).toHaveTextContent('09:30'),
    );
    expect(within(cell(/^Quinta-feira, 17\/12\/2026/)).queryByRole('link')).not.toBeInTheDocument();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it('[CMP-09.5] "Desfazer" fica 8 s e chama schedule com o horário anterior', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ items: [item()] });
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);
    await screen.findByText('Post arrastável');
    mockLayout();

    await dragByKeyboard(user, '[ArrowRight]');
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    const options = toastSuccess.mock.calls[0]![1] as {
      duration: number;
      action: { label: string; onClick: () => void };
    };
    expect(options.duration).toBe(8000);
    expect(options.action.label).toBe('Desfazer');

    options.action.onClick();

    await waitFor(() => expect(scheduleCalls(calls)).toHaveLength(2));
    expect(scheduleCalls(calls)[1]!.body).toEqual({ at: '2026-12-16T12:30:00.000Z' });
    await waitFor(() => expect(toastSuccess).toHaveBeenLastCalledWith('Post voltou para 16/12 às 09:30'));
  });

  it.each([
    ['EDITOR', item()],
    ['VIEWER', item()],
    ['MANAGER (rascunho)', item({ status: 'DRAFT', isPlanned: true, reschedulable: false })],
    ['MANAGER (publicado)', item({ status: 'PUBLISHED', reschedulable: false })],
  ] as const)('[CMP-09.7] %s não arrasta nem tem "Mover para…"', async (label, entry) => {
    const user = userEvent.setup();
    const role = label.startsWith('MANAGER') ? 'MANAGER' : (label as LocationRole);
    const { calls } = setup({ role, items: [entry] });
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);
    await screen.findByText('Post arrastável');
    mockLayout();

    expect(screen.queryByRole('button', { name: 'Mover para…' })).not.toBeInTheDocument();
    expect(card().closest('[data-dragging], .group\\/drag')).toBeNull();
    card().focus();
    await user.keyboard('[Space][ArrowRight][Space]');
    expect(screen.queryByText(/pego\. Use as setas/)).not.toBeInTheDocument();
    expect(scheduleCalls(calls)).toHaveLength(0);
  });

  it('[CMP-09.6] "Mover para…" reagenda sem mouse', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ items: [item()] });
    renderApp(`${CALENDAR}?visao=mes&data=2026-12-14`);
    await screen.findByText('Post arrastável');

    screen.getByRole('button', { name: 'Mover para…' }).focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: 'Mover post' });
    const hour = within(dialog).getByLabelText('Hora (24 h)');
    await user.clear(hour);
    await user.type(hour, '10:00');
    within(dialog).getByRole('button', { name: 'Mover post' }).focus();
    await user.keyboard('{Enter}');

    await waitFor(() => expect(scheduleCalls(calls)).toHaveLength(1));
    expect(scheduleCalls(calls)[0]!.body).toEqual({ at: '2026-12-16T13:00:00.000Z' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(toastSuccess.mock.calls[0]![0]).toBe('Post movido para 16/12 às 10:00'));
  });
});

describe('calendário: clique depois de soltar', () => {
  it('[CMP-09.1] o clique que segue o soltar com o mouse não abre o post (navegação nativa do link)', async () => {
    const { swallowClickAfterDrop } = await import('../calendar-dnd');
    const link = document.createElement('a');
    link.href = '/l/x/posts/y';
    document.body.append(link);
    const reached = vi.fn();
    link.addEventListener('click', reached);
    const click = () => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      link.dispatchEvent(event);
      return event.defaultPrevented;
    };

    swallowClickAfterDrop();
    expect(click()).toBe(true);
    expect(reached).not.toHaveBeenCalled();
    // Só o primeiro clique: o seguinte chega ao link.
    expect(click()).toBe(false);
    expect(reached).toHaveBeenCalledTimes(1);
    link.remove();
  });
});
