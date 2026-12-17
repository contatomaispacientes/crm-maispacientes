import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import type {
  BulkResult,
  IntegrationStatus,
  LocationDto,
  LocationRole,
  Paginated,
  PostSummary,
  SocialAccountDto,
} from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }));

const base = `/locations/${LOCATION_A}`;
const LIST = `/l/${LOCATION_A}/calendario?visao=lista&data=2026-12-14&status=SCHEDULED`;
const ACCOUNT_IG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LIMIT_TEXT =
  'Dá para aplicar uma ação em massa a até 500 posts por vez. Use os filtros para selecionar menos.';

const accounts: SocialAccountDto[] = [
  {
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
  },
];

const postId = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const post = (n: number, caption: string): PostSummary => ({
  id: postId(n),
  status: 'SCHEDULED',
  scheduledAt: `2026-12-${String(14 + n).padStart(2, '0')}T21:05:00.000Z`,
  plannedAt: null,
  captionPreview: caption,
  thumbnailAssetId: null,
  thumbnail: null,
  mediaCount: 0,
  targets: [{ id: `t${n}`, accountId: ACCOUNT_IG, platform: 'INSTAGRAM', status: 'SCHEDULED' }],
  createdBy: { id: 'u1', name: 'Ana' },
  updatedAt: '2026-12-10T12:00:00.000Z',
  seriesId: null,
  queueId: null,
  approvalStatus: 'NONE',
});
const page = [post(1, 'Dica de verão'), post(2, 'Consulta de rotina'), post(3, 'Vacinação')];

const noAttention: IntegrationStatus = {
  counts: { ACTIVE: 1, NEEDS_REAUTH: 0, DISCONNECTED: 0 },
  actionRequired: [],
};

function setup({
  role = 'MANAGER',
  total = 3,
  ids = (): Response => json({ ids: page.map((p) => p.id), total: 3 }),
  bulk = (req: MockRequest): Response | Promise<Response> =>
    json({
      total: (req.body as { postIds: string[] }).postIds.length,
      succeeded: (req.body as { postIds: string[] }).postIds.length,
      failed: [],
    } satisfies BulkResult),
}: {
  role?: LocationRole;
  total?: number;
  ids?: (req: MockRequest) => Response | Promise<Response>;
  bulk?: (req: MockRequest) => Response | Promise<Response>;
} = {}) {
  if (role !== 'MANAGER') signIn('MEMBER');
  const loc = location(LOCATION_A, 'Clínica Alfa', role);
  return mockApi({
    [`GET ${base}`]: () => json(loc),
    'GET /locations': () =>
      json({ items: [loc], page: 1, pageSize: 50, total: 1 } satisfies Paginated<LocationDto>),
    [`GET ${base}/social-accounts`]: () => json(accounts),
    [`GET ${base}/integration-status`]: () => json(noAttention),
    [`GET ${base}/posts`]: () => json({ items: page, page: 1, pageSize: 50, total }),
    [`GET ${base}/posts/ids`]: ids,
    [`POST ${base}/posts/bulk`]: bulk,
  });
}

const bar = () => screen.getByRole('region', { name: 'Seleção e ações em massa' });
const rowBox = (caption: string) => screen.getByRole('checkbox', { name: `Selecionar o post “${caption}”` });
const bulkCalls = (calls: MockRequest[]) => calls.filter((c) => c.path === `${base}/posts/bulk`);
const postsListCalls = (calls: MockRequest[]) => calls.filter((c) => c.path === `${base}/posts`);

async function openList() {
  renderApp(LIST);
  await screen.findByRole('checkbox', { name: 'Selecionar o post “Dica de verão”' });
}

async function selectAllOnPage(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(bar()).getByRole('button', { name: 'Selecionar página' }));
  expect(within(bar()).getByText('3 posts selecionados')).toBeInTheDocument();
}

async function expectNoAxeViolations() {
  // O contraste depende do CSS, que o jsdom não calcula.
  const { violations } = await axe(document.body, { rules: { 'color-contrast': { enabled: false } } });
  expect(violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html.slice(0, 120)) }))).toEqual([]);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
  signIn('OWNER');
  toastError.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Lista: seleção (CMP-10.1)', () => {
  it('[CMP-10.1] seleciona post a post e mostra quantos estão selecionados', async () => {
    const user = userEvent.setup();
    setup();
    await openList();

    expect(within(bar()).getByText('Nenhum post selecionado')).toBeInTheDocument();
    await user.click(rowBox('Dica de verão'));
    expect(within(bar()).getByText('1 post selecionado')).toBeInTheDocument();
    await user.click(rowBox('Vacinação'));
    expect(within(bar()).getByText('2 posts selecionados')).toBeInTheDocument();
    expect(rowBox('Consulta de rotina')).not.toBeChecked();

    await user.click(rowBox('Dica de verão'));
    expect(within(bar()).getByText('1 post selecionado')).toBeInTheDocument();
  });

  it('[CMP-10.1] "Selecionar página" marca todos os posts da página e desmarca de novo', async () => {
    const user = userEvent.setup();
    setup();
    await openList();

    await selectAllOnPage(user);
    for (const p of page) expect(rowBox(p.captionPreview)).toBeChecked();

    await user.click(within(bar()).getByRole('button', { name: 'Desmarcar página' }));
    expect(within(bar()).getByText('Nenhum post selecionado')).toBeInTheDocument();
    for (const p of page) expect(rowBox(p.captionPreview)).not.toBeChecked();
  });

  it('[CMP-10.1] "Selecionar todos os N" busca os ids com os filtros da lista, sem a página', async () => {
    const user = userEvent.setup();
    const allIds = Array.from({ length: 120 }, (_, i) => postId(i + 1));
    const { calls } = setup({ total: 120, ids: () => json({ ids: allIds, total: 120 }) });
    await openList();

    await user.click(within(bar()).getByRole('button', { name: 'Selecionar todos os 120' }));

    expect(await within(bar()).findByText('120 posts selecionados')).toBeInTheDocument();
    const query = Object.fromEntries(calls.find((c) => c.path === `${base}/posts/ids`)!.query);
    expect(query).toMatchObject({ status: 'SCHEDULED', from: '2026-12-01', to: '2026-12-31' });
    expect(query).not.toHaveProperty('page');
    expect(query).not.toHaveProperty('pageSize');
    for (const p of page) expect(rowBox(p.captionPreview)).toBeChecked();
    expect(within(bar()).queryByRole('button', { name: /Selecionar todos/ })).not.toBeInTheDocument();
  });

  it('[CMP-10.5] com mais de 500 posts nos filtros, "Selecionar todos" fica desabilitado com a explicação', async () => {
    setup({ total: 501 });
    await openList();

    const button = within(bar()).getByRole('button', { name: 'Selecionar todos os 501' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(LIMIT_TEXT);
    expect(within(bar()).getByText(LIMIT_TEXT)).toBeVisible();
  });

  it('[CMP-10.5] a API recusando com BULK_TOO_LARGE mostra o limite', async () => {
    const user = userEvent.setup();
    setup({ bulk: () => apiError(422, 'BULK_TOO_LARGE', 'Erro', { max: 500 }) });
    await openList();
    await selectAllOnPage(user);

    await user.click(within(bar()).getByRole('button', { name: 'Cancelar' }));
    await user.click(screen.getByRole('button', { name: 'Cancelar 3 posts' }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith(LIMIT_TEXT));
  });
});

describe('Lista: ações em massa (CMP-10.2 a CMP-10.4)', () => {
  it('[CMP-10.2] "Adiar" para frente monta o corpo com quantidade e unidade', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await openList();
    await selectAllOnPage(user);

    await user.click(within(bar()).getByRole('button', { name: 'Adiar' }));
    const dialog = screen.getByRole('dialog', { name: 'Adiar 3 posts' });
    const amount = within(dialog).getByRole('spinbutton', { name: 'Quantidade' });
    await user.clear(amount);
    await user.type(amount, '2');
    await user.click(within(dialog).getByRole('button', { name: 'Adiar 3 posts' }));

    await waitFor(() => expect(bulkCalls(calls)).toHaveLength(1));
    expect(bulkCalls(calls)[0]!.body).toEqual({
      action: 'SHIFT',
      postIds: page.map((p) => p.id),
      amount: 2,
      unit: 'DAYS',
    });
  });

  it('[CMP-10.2] "Adiar" para trás vira amount negativo, em horas', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await openList();
    await user.click(rowBox('Consulta de rotina'));

    await user.click(within(bar()).getByRole('button', { name: 'Adiar' }));
    const dialog = screen.getByRole('dialog', { name: 'Adiar 1 post' });
    const amount = within(dialog).getByRole('spinbutton', { name: 'Quantidade' });
    await user.clear(amount);
    await user.type(amount, '3');
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Unidade' }), 'HOURS');
    await user.click(within(dialog).getByRole('radio', { name: 'Para trás (mais cedo)' }));
    await user.click(within(dialog).getByRole('button', { name: 'Adiar 1 post' }));

    await waitFor(() => expect(bulkCalls(calls)).toHaveLength(1));
    expect(bulkCalls(calls)[0]!.body).toEqual({
      action: 'SHIFT',
      postIds: [postId(2)],
      amount: -3,
      unit: 'HOURS',
    });
  });

  it('[CMP-10.2] "Adiar" recusa quantidade zero sem chamar a API', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await openList();
    await user.click(rowBox('Vacinação'));

    await user.click(within(bar()).getByRole('button', { name: 'Adiar' }));
    const dialog = screen.getByRole('dialog', { name: 'Adiar 1 post' });
    const amount = within(dialog).getByRole('spinbutton', { name: 'Quantidade' });
    await user.clear(amount);
    await user.type(amount, '0');
    await user.click(within(dialog).getByRole('button', { name: 'Adiar 1 post' }));

    expect(within(dialog).getByRole('alert')).toHaveTextContent('Informe um número inteiro de 1 a 365.');
    expect(bulkCalls(calls)).toHaveLength(0);
  });

  it('[CMP-10.3] "Cancelar" pede confirmação com a quantidade e só então envia', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await openList();
    await selectAllOnPage(user);

    await user.click(within(bar()).getByRole('button', { name: 'Cancelar' }));
    const confirm = screen.getByRole('alertdialog', { name: 'Cancelar 3 posts?' });
    await user.click(within(confirm).getByRole('button', { name: 'Voltar' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(bulkCalls(calls)).toHaveLength(0);

    await user.click(within(bar()).getByRole('button', { name: 'Cancelar' }));
    await user.click(screen.getByRole('button', { name: 'Cancelar 3 posts' }));
    await waitFor(() => expect(bulkCalls(calls)).toHaveLength(1));
    expect(bulkCalls(calls)[0]!.body).toEqual({ action: 'CANCEL', postIds: page.map((p) => p.id) });
  });

  it('[CMP-10.3] "Apagar" pede confirmação com a quantidade', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await openList();
    await user.click(rowBox('Dica de verão'));
    await user.click(rowBox('Vacinação'));

    await user.click(within(bar()).getByRole('button', { name: 'Apagar' }));
    const confirm = screen.getByRole('alertdialog', { name: 'Apagar 2 posts?' });
    await user.click(within(confirm).getByRole('button', { name: 'Apagar 2 posts' }));

    await waitFor(() => expect(bulkCalls(calls)).toHaveLength(1));
    expect(bulkCalls(calls)[0]!.body).toEqual({ action: 'DELETE', postIds: [postId(1), postId(3)] });
  });

  it('[CMP-10.3] mostra progresso indeterminado e bloqueia a barra até a resposta', async () => {
    const user = userEvent.setup();
    let respond!: (response: Response) => void;
    setup({ bulk: () => new Promise<Response>((resolve) => (respond = resolve)) });
    await openList();
    await selectAllOnPage(user);

    await user.click(within(bar()).getByRole('button', { name: 'Cancelar' }));
    await user.click(screen.getByRole('button', { name: 'Cancelar 3 posts' }));

    const progress = await screen.findByRole('progressbar', { name: 'Aplicando a ação em massa' });
    expect(progress).not.toHaveAttribute('value');
    expect(progress).not.toHaveAttribute('aria-valuenow');
    for (const name of ['Adiar', 'Cancelar', 'Apagar', 'Desmarcar página']) {
      expect(within(bar()).getByRole('button', { name })).toBeDisabled();
    }
    expect(rowBox('Vacinação')).toBeDisabled();

    respond(json({ total: 3, succeeded: 3, failed: [] } satisfies BulkResult));
    expect(await screen.findByRole('dialog', { name: '3 de 3 atualizados' })).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('[CMP-10.4] resultado parcial: "X de Y atualizados" com o código e a mensagem de cada falha, e a lista recarrega', async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      bulk: () =>
        json({
          total: 3,
          succeeded: 1,
          failed: [
            {
              postId: postId(1),
              captionPreview: 'Dica de verão',
              code: 'POST_LOCKED',
              message: 'Já saiu para publicação e não pode mais mudar.',
            },
            {
              postId: postId(3),
              captionPreview: '',
              code: 'SCHEDULE_IN_PAST',
              message: 'O novo horário ficaria no passado.',
            },
          ],
        } satisfies BulkResult),
    });
    await openList();
    await selectAllOnPage(user);
    const listCallsBefore = postsListCalls(calls).length;

    await user.click(within(bar()).getByRole('button', { name: 'Adiar' }));
    await user.click(screen.getByRole('button', { name: 'Adiar 3 posts' }));

    const dialog = await screen.findByRole('dialog', { name: '1 de 3 atualizados' });
    const rows = within(within(dialog).getByRole('table', { name: 'Posts que não foram atualizados' }))
      .getAllByRole('row')
      .slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Dica de verão');
    expect(rows[0]).toHaveTextContent('Já saiu para publicação e não pode mais mudar.');
    expect(rows[0]).toHaveTextContent('POST_LOCKED');
    expect(rows[1]).toHaveTextContent('Sem legenda');
    expect(rows[1]).toHaveTextContent('O novo horário ficaria no passado.');
    expect(rows[1]).toHaveTextContent('SCHEDULE_IN_PAST');

    // A seleção zera e as consultas de posts são invalidadas.
    await waitFor(() => expect(postsListCalls(calls).length).toBeGreaterThan(listCallsBefore));
    await user.click(within(dialog).getByRole('button', { name: 'Entendi' }));
    expect(within(bar()).getByText('Nenhum post selecionado')).toBeInTheDocument();
  });

  it('[CMP-10.4] 429 RATE_LIMITED mostra o aviso e mantém a seleção', async () => {
    const user = userEvent.setup();
    setup({ bulk: () => apiError(429, 'RATE_LIMITED') });
    await openList();
    await selectAllOnPage(user);

    await user.click(within(bar()).getByRole('button', { name: 'Apagar' }));
    await user.click(screen.getByRole('button', { name: 'Apagar 3 posts' }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith('Muitas tentativas seguidas. Aguarde um instante.'),
    );
    expect(within(bar()).getByText('3 posts selecionados')).toBeInTheDocument();
  });
});

describe('Lista: permissões e acessibilidade', () => {
  it('[CMP-10.7] VIEWER não vê caixas de seleção nem a barra de ações em massa', async () => {
    setup({ role: 'VIEWER' });
    renderApp(LIST);
    await screen.findByText('Dica de verão');

    expect(screen.queryAllByRole('checkbox', { name: /Selecionar o post/ })).toHaveLength(0);
    expect(screen.queryByRole('region', { name: 'Seleção e ações em massa' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Adiar' })).not.toBeInTheDocument();
  });

  it('[CMP-10.7][CAT-06.1] EDITOR vê a barra só com "Definir categoria" e "Adicionar tags"', async () => {
    setup({ role: 'EDITOR' });
    await openList();

    expect(screen.getAllByRole('checkbox', { name: /Selecionar o post/ })).toHaveLength(3);
    for (const name of ['Definir categoria', 'Adicionar tags']) {
      expect(within(bar()).getByRole('button', { name })).toBeInTheDocument();
    }
    for (const name of ['Adiar', 'Cancelar', 'Apagar']) {
      expect(within(bar()).queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it('[CMP-10.1] fora da visão Lista não há seleção', async () => {
    setup();
    renderApp(`/l/${LOCATION_A}/calendario?visao=semana&data=2026-12-14`);
    // Desde a tarefa 10, a Semana é a grade de horários (sem a Lista nem a seleção).
    await screen.findByRole('heading', { name: 'Calendário' });
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Seleção e ações em massa' })).not.toBeInTheDocument();
  });

  it('[CMP-10.1] axe sem violações na Lista com seleção, na confirmação e no resultado', async () => {
    const user = userEvent.setup();
    setup({
      bulk: () =>
        json({
          total: 3,
          succeeded: 2,
          failed: [
            {
              postId: postId(2),
              captionPreview: 'Consulta de rotina',
              code: 'POST_NOT_DELETABLE',
              message: 'Tem destino agendado ou em publicação; cancele antes de apagar.',
            },
          ],
        } satisfies BulkResult),
    });
    await openList();
    await user.click(rowBox('Dica de verão'));
    await expectNoAxeViolations();

    await selectAllOnPage(user);
    await user.click(within(bar()).getByRole('button', { name: 'Adiar' }));
    await screen.findByRole('dialog', { name: 'Adiar 3 posts' });
    await expectNoAxeViolations();
    await user.click(screen.getByRole('button', { name: 'Voltar' }));

    await user.click(within(bar()).getByRole('button', { name: 'Apagar' }));
    await screen.findByRole('alertdialog', { name: 'Apagar 3 posts?' });
    await expectNoAxeViolations();
    await user.click(screen.getByRole('button', { name: 'Apagar 3 posts' }));

    await screen.findByRole('dialog', { name: '2 de 3 atualizados' });
    await expectNoAxeViolations();
  });
});
