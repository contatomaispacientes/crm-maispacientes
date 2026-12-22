import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import {
  HISTORY_ERROR_MESSAGES,
  HISTORY_IMPORT_DIALOG_NOTE,
  HISTORY_IMPORT_FAILURE_MESSAGES,
  HISTORY_IMPORT_POLL_MS,
  type HistoryImportView,
  type IntegrationStatus,
  type LocationDto,
  type LocationRole,
  type Paginated,
  type SocialAccountDto,
} from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const toastError = vi.hoisted(() => vi.fn());
const toastSuccess = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError, success: toastSuccess } }));

const base = `/locations/${LOCATION_A}`;
const URL_CONTAS = `/l/${LOCATION_A}/contas`;

const active: SocialAccountDto = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  platform: 'INSTAGRAM',
  type: 'INSTAGRAM_BUSINESS',
  authProvider: 'META_FACEBOOK',
  name: 'Vila Gastro',
  username: 'vilagastro',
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
const needsReauth: SocialAccountDto = {
  ...active,
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  platform: 'TIKTOK',
  type: 'TIKTOK_PROFILE',
  authProvider: 'TIKTOK',
  name: 'Vila no TikTok',
  status: 'NEEDS_REAUTH',
  statusReason: 'TOKEN_REVOKED',
  statusReasonLabel: 'O acesso foi removido na rede',
  validity: null,
  needsAttention: true,
};
const disconnected: SocialAccountDto = {
  ...active,
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  platform: 'FACEBOOK',
  type: 'FACEBOOK_PAGE',
  name: 'Página antiga',
  status: 'DISCONNECTED',
  validity: null,
};

const IMPORT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const running: HistoryImportView = {
  id: IMPORT_ID,
  accountId: active.id,
  status: 'RUNNING',
  since: '2025-12-22',
  auto: false,
  postsFound: 40,
  postsImported: 18,
  postsSkipped: 2,
  daysImported: 0,
  failureMessage: null,
  createdAt: '2026-12-22T12:00:00.000Z',
  startedAt: '2026-12-22T12:00:05.000Z',
  finishedAt: null,
};
const done: HistoryImportView = {
  ...running,
  status: 'DONE',
  postsImported: 38,
  daysImported: 90,
  finishedAt: '2026-12-22T12:10:00.000Z',
};

const noAttention: IntegrationStatus = {
  counts: { ACTIVE: 1, NEEDS_REAUTH: 1, DISCONNECTED: 1 },
  actionRequired: [],
};

type Handler = (req: MockRequest) => Response | Promise<Response>;

function handlers({
  role = 'MANAGER',
  accounts = [active, needsReauth, disconnected],
  imports = (): Response => json({ items: [] }),
  extra = {},
}: {
  role?: LocationRole;
  accounts?: SocialAccountDto[];
  imports?: Handler;
  extra?: Record<string, Handler>;
} = {}) {
  return {
    [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', role)),
    [`GET ${base}/social-accounts`]: () => json(accounts),
    [`GET ${base}/integration-status`]: () => json(noAttention),
    [`GET ${base}/social-providers`]: () => json([]),
    [`GET ${base}/history-imports`]: imports,
    ...extra,
  };
}

const row = (name: string) => screen.getByText(name).closest('li') as HTMLElement;
const importCalls = (calls: MockRequest[]) => calls.filter((c) => c.path === `${base}/history-imports`);

beforeEach(() => {
  toastError.mockReset();
  toastSuccess.mockReset();
  signIn('MEMBER');
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Contas: importar o histórico', () => {
  it('[HIS-01.1] o diálogo tem 3, 6, 12 e 24 meses, padrão 12, e o aviso de somente leitura', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers({
        extra: {
          [`POST ${base}/social-accounts/${active.id}/history-imports`]: () =>
            json({ ...running, status: 'QUEUED' }, 202),
        },
      }),
    );
    renderApp(URL_CONTAS);

    await user.click(await screen.findByRole('button', { name: 'Importar histórico de Vila Gastro' }));
    const dialog = await screen.findByRole('dialog', { name: 'Importar o histórico de Vila Gastro' });
    const options = within(dialog).getAllByRole('radio');
    expect(options.map((option) => (option as HTMLInputElement).value)).toEqual(['3', '6', '12', '24']);
    expect(within(dialog).getByRole('radio', { name: 'Últimos 12 meses' })).toBeChecked();
    expect(dialog).toHaveTextContent(HISTORY_IMPORT_DIALOG_NOTE);

    await user.click(within(dialog).getByRole('radio', { name: 'Últimos 24 meses' }));
    await user.click(within(dialog).getByRole('button', { name: 'Importar' }));

    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ months: 24 }));
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith('Importação do histórico de Vila Gastro iniciada.'),
    );
  });

  it('[HIS-01.1] confirma o período padrão de 12 meses sem mudar nada', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers({
        extra: {
          [`POST ${base}/social-accounts/${active.id}/history-imports`]: () => json(running, 202),
        },
      }),
    );
    renderApp(URL_CONTAS);

    await user.click(await screen.findByRole('button', { name: 'Importar histórico de Vila Gastro' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Importar' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ months: 12 }));
  });

  it('[HIS-01.1] conta NEEDS_REAUTH ou DISCONNECTED: botão desabilitado com o motivo', async () => {
    mockApi(handlers());
    renderApp(URL_CONTAS);

    const reauth = await screen.findByRole('button', { name: 'Importar histórico de Vila no TikTok' });
    expect(reauth).toBeDisabled();
    expect(reauth).toHaveAccessibleDescription('Reconecte a conta para importar o histórico.');
    const old = screen.getByRole('button', { name: 'Importar histórico de Página antiga' });
    expect(old).toBeDisabled();
    expect(old).toHaveAccessibleDescription('A conta está desconectada: reconecte para importar.');
    expect(screen.getByRole('button', { name: 'Importar histórico de Vila Gastro' })).toBeEnabled();
  });

  it.each<LocationRole>(['EDITOR', 'VIEWER'])(
    '[HIS-01.1] %s não vê "Importar histórico" nem "Importar todas", mas vê o andamento',
    async (role) => {
      mockApi(handlers({ role, imports: () => json({ items: [done] }) }));
      renderApp(URL_CONTAS);

      await screen.findByText('Vila Gastro');
      expect(await within(row('Vila Gastro')).findByText('Concluída')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Importar histórico/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Importar todas' })).not.toBeInTheDocument();
    },
  );

  it('[HIS-01.1] 409 HISTORY_IMPORT_RUNNING e ACCOUNT_NOT_ACTIVE viram toast em pt-BR; 429 também', async () => {
    const user = userEvent.setup();
    let answer: Response = apiError(409, 'HISTORY_IMPORT_RUNNING');
    mockApi(
      handlers({
        extra: { [`POST ${base}/social-accounts/${active.id}/history-imports`]: () => answer },
      }),
    );
    renderApp(URL_CONTAS);

    const start = async () => {
      await user.click(await screen.findByRole('button', { name: 'Importar histórico de Vila Gastro' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Importar' }));
    };
    await start();
    await waitFor(() =>
      expect(toastError).toHaveBeenLastCalledWith(HISTORY_ERROR_MESSAGES.HISTORY_IMPORT_RUNNING),
    );
    answer = apiError(409, 'ACCOUNT_NOT_ACTIVE');
    await start();
    await waitFor(() =>
      expect(toastError).toHaveBeenLastCalledWith(HISTORY_ERROR_MESSAGES.ACCOUNT_NOT_ACTIVE),
    );
    answer = apiError(429, 'RATE_LIMITED');
    await start();
    await waitFor(() =>
      expect(toastError).toHaveBeenLastCalledWith('Muitas tentativas seguidas. Aguarde um instante.'),
    );
  });

  it('[HIS-01.2] "Importar todas" inicia na sub-conta e mostra iniciadas e puladas', async () => {
    const user = userEvent.setup();
    const { calls } = mockApi(
      handlers({
        extra: { [`POST ${base}/history-imports`]: () => json({ started: 2, skipped: 1 }, 202) },
      }),
    );
    renderApp(URL_CONTAS);

    await user.click(await screen.findByRole('button', { name: 'Importar todas' }));
    const dialog = await screen.findByRole('dialog', { name: 'Importar o histórico de todas as contas' });
    await user.click(within(dialog).getByRole('radio', { name: 'Últimos 6 meses' }));
    await user.click(within(dialog).getByRole('button', { name: 'Importar todas' }));

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith('2 importações iniciadas, 1 pulada (já em andamento).'),
    );
    expect(importCalls(calls).find((c) => c.method === 'POST')?.body).toEqual({ months: 6 });
  });

  it('[HIS-01.5] mostra situação, contadores, dias, início e fim, e consulta até terminar', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let current: HistoryImportView = running;
    const { calls } = mockApi(handlers({ imports: () => json({ items: [current] }) }));
    renderApp(URL_CONTAS);

    const line = await screen.findByRole('group', { name: 'Histórico de Vila Gastro' });
    expect(within(line).getByText('Importando')).toBeInTheDocument();
    expect(line).toHaveTextContent(
      '40 posts encontrados · 18 importados · 2 ignorados · 0 dias de histórico',
    );
    expect(line).toHaveTextContent('Início');
    expect(line).not.toHaveTextContent('Fim');
    // Enquanto roda, o botão de importar dá lugar a "Cancelar".
    expect(
      screen.queryByRole('button', { name: 'Importar histórico de Vila Gastro' }),
    ).not.toBeInTheDocument();

    current = done;
    const before = importCalls(calls).length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HISTORY_IMPORT_POLL_MS);
    });
    await waitFor(() => expect(within(line).getByText('Concluída')).toBeInTheDocument());
    expect(importCalls(calls).length).toBeGreaterThan(before);
    expect(line).toHaveTextContent('38 importados');
    expect(line).toHaveTextContent('90 dias de histórico');
    expect(line).toHaveTextContent('Fim');

    // Terminou: a consulta periódica para.
    const after = importCalls(calls).length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HISTORY_IMPORT_POLL_MS * 3);
    });
    expect(importCalls(calls).length).toBe(after);
    expect(screen.getByRole('button', { name: 'Importar histórico de Vila Gastro' })).toBeEnabled();
  });

  it('[HIS-01.5] PARTIAL e FAILED mostram o motivo em pt-BR', async () => {
    const partial: HistoryImportView = {
      ...done,
      status: 'PARTIAL',
      failureMessage: HISTORY_IMPORT_FAILURE_MESSAGES.PERMISSION_MISSING,
    };
    const failed: HistoryImportView = {
      ...done,
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      accountId: needsReauth.id,
      status: 'FAILED',
      failureMessage: HISTORY_IMPORT_FAILURE_MESSAGES.NEEDS_REAUTH,
    };
    mockApi(handlers({ imports: () => json({ items: [partial, failed] }) }));
    renderApp(URL_CONTAS);

    const first = await screen.findByRole('group', { name: 'Histórico de Vila Gastro' });
    expect(within(first).getByText('Concluída em parte')).toBeInTheDocument();
    expect(first).toHaveTextContent(HISTORY_IMPORT_FAILURE_MESSAGES.PERMISSION_MISSING);
    const second = screen.getByRole('group', { name: 'Histórico de Vila no TikTok' });
    expect(within(second).getByText('Falhou')).toBeInTheDocument();
    expect(second).toHaveTextContent(HISTORY_IMPORT_FAILURE_MESSAGES.NEEDS_REAUTH);
  });

  it('[HIS-01.6] "Cancelar" chama a rota e atualiza o andamento', async () => {
    const user = userEvent.setup();
    let current: HistoryImportView = running;
    const { calls } = mockApi(
      handlers({
        imports: () => json({ items: [current] }),
        extra: {
          [`POST ${base}/history-imports/${IMPORT_ID}/cancel`]: () => {
            current = {
              ...running,
              status: 'CANCELED',
              failureMessage: HISTORY_IMPORT_FAILURE_MESSAGES.CANCELED,
              finishedAt: '2026-12-22T12:03:00.000Z',
            };
            return new Response(null, { status: 204 });
          },
        },
      }),
    );
    renderApp(URL_CONTAS);

    const line = await screen.findByRole('group', { name: 'Histórico de Vila Gastro' });
    await user.click(within(line).getByRole('button', { name: 'Cancelar a importação de Vila Gastro' }));

    await waitFor(() => expect(within(line).getByText('Cancelada')).toBeInTheDocument());
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/cancel'))).toBe(true);
    expect(toastSuccess).toHaveBeenCalledWith('Importação cancelada. O que já tinha sido importado ficou.');
    expect(within(line).queryByRole('button', { name: /Cancelar/ })).not.toBeInTheDocument();
  });

  it('[HIS-01.5] a tela de contas com andamento não tem violações de acessibilidade', async () => {
    mockApi(handlers({ imports: () => json({ items: [running] }) }));
    const { container } = renderApp(URL_CONTAS);
    await screen.findByRole('group', { name: 'Histórico de Vila Gastro' });

    const { violations } = await axe(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((v) => v.id)).toEqual([]);
  });
});

describe('Agência → Sub-contas: importar o histórico de todas', () => {
  const alfa: LocationDto = {
    id: LOCATION_A,
    name: 'Clínica Alfa',
    timezone: 'America/Sao_Paulo',
    status: 'ACTIVE',
    createdAt: '2026-11-30T12:00:00.000Z',
  };
  const page: Paginated<LocationDto> = { items: [alfa], page: 1, pageSize: 20, total: 1 };

  it('[HIS-01.2] OWNER confirma e vê o resumo de iniciadas e puladas', async () => {
    signIn('OWNER');
    const user = userEvent.setup();
    const { calls } = mockApi({
      'GET /locations': () => json(page),
      'POST /agency/history-imports': () => json({ started: 7, skipped: 2 }, 202),
    });
    renderApp('/agencia/sub-contas');

    await user.click(
      await screen.findByRole('button', { name: 'Importar histórico de todas as sub-contas' }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: 'Importar o histórico de todas as sub-contas?',
    });
    expect(calls.some((c) => c.path === '/agency/history-imports')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Importar' }));

    expect(await within(dialog).findByRole('status')).toHaveTextContent(
      '7 importações iniciadas, 2 puladas (já em andamento).',
    );
    expect(calls.find((c) => c.path === '/agency/history-imports')?.body).toEqual({ months: 12 });
  });

  it('[HIS-01.2] ADMIN vê o botão; erro vira toast em pt-BR', async () => {
    signIn('ADMIN');
    const user = userEvent.setup();
    mockApi({
      'GET /locations': () => json(page),
      'POST /agency/history-imports': () => apiError(429, 'RATE_LIMITED'),
    });
    renderApp('/agencia/sub-contas');

    await user.click(
      await screen.findByRole('button', { name: 'Importar histórico de todas as sub-contas' }),
    );
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Importar' }));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith('Muitas tentativas seguidas. Aguarde um instante.'),
    );
  });
});
