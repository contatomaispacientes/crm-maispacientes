import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import type {
  ConnectInviteCreated,
  ConnectInviteDto,
  IntegrationStatus,
  LocationRole,
  Paginated,
} from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const toastError = vi.hoisted(() => vi.fn());
const toastSuccess = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError, success: toastSuccess } }));

const base = `/locations/${LOCATION_A}`;
const URL_CONVITES = `/l/${LOCATION_A}/contas?aba=convites`;

const activeInvite: ConnectInviteDto = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  platforms: ['INSTAGRAM', 'FACEBOOK'],
  createdBy: { name: 'Ana Souza' },
  createdAt: '2026-12-01T12:00:00.000Z',
  expiresAt: '2026-12-08T12:00:00.000Z',
  status: 'ACTIVE',
  accountsConnected: 2,
};
const expiredInvite: ConnectInviteDto = {
  ...activeInvite,
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  platforms: ['TIKTOK'],
  status: 'EXPIRED',
  accountsConnected: 0,
};
const revokedInvite: ConnectInviteDto = {
  ...activeInvite,
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  platforms: ['YOUTUBE'],
  createdBy: { name: 'Bruno Lima' },
  status: 'REVOKED',
  accountsConnected: 1,
};
const URL_LINK =
  'http://app.test/conectar#token=AAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBB.CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';

const noAttention: IntegrationStatus = {
  counts: { ACTIVE: 0, NEEDS_REAUTH: 0, DISCONNECTED: 0 },
  actionRequired: [],
};

const page = (items: ConnectInviteDto[], total = items.length): Paginated<ConnectInviteDto> => ({
  items,
  page: 1,
  pageSize: 20,
  total,
});

function handlers(
  invites: () => Response,
  {
    role = 'MANAGER',
    extra = {},
  }: {
    role?: LocationRole;
    extra?: Record<string, (req: MockRequest) => Response | Promise<Response>>;
  } = {},
) {
  return {
    [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', role)),
    [`GET ${base}/social-accounts`]: () => json([]),
    [`GET ${base}/integration-status`]: () => json(noAttention),
    [`GET ${base}/social-providers`]: () => json([]),
    [`GET ${base}/connect-invites`]: invites,
    ...extra,
  };
}

const invitesTable = () => screen.findByRole('table', { name: 'Convites da sub-conta' });
const rowOf = (text: string) => screen.getByText(text).closest('tr') as HTMLElement;

beforeEach(() => {
  toastError.mockReset();
  toastSuccess.mockReset();
  signIn('MEMBER');
});

describe('aba de convites', () => {
  it('[CON-09.3] lista redes, criador, datas, estado com texto e contas conectadas', async () => {
    const { calls } = mockApi(handlers(() => json(page([activeInvite, expiredInvite, revokedInvite]))));
    renderApp(URL_CONVITES);

    const table = await invitesTable();
    expect(screen.getByRole('tab', { name: 'Convites' })).toHaveAttribute('aria-selected', 'true');
    const ativo = within(table).getByText('Instagram').closest('tr') as HTMLElement;
    expect(within(ativo).getByText('Facebook')).toBeInTheDocument();
    expect(within(ativo).getByText('Ana Souza')).toBeInTheDocument();
    expect(within(ativo).getByText('Ativo')).toBeInTheDocument();
    expect(within(ativo).getByText('2')).toBeInTheDocument();
    expect(ativo.querySelectorAll('time')).toHaveLength(2);

    expect(within(rowOf('TikTok')).getByText('Vencido')).toBeInTheDocument();
    expect(within(rowOf('Bruno Lima')).getByText('Revogado')).toBeInTheDocument();
    // Selo com ícone além do texto.
    for (const label of ['Ativo', 'Vencido', 'Revogado']) {
      expect(screen.getByText(label).closest('span')?.querySelector('svg')).not.toBeNull();
    }
    // Só o convite ativo pode ser revogado.
    expect(within(ativo).getByRole('button', { name: /Revogar/ })).toBeInTheDocument();
    expect(within(rowOf('TikTok')).queryByRole('button', { name: /Revogar/ })).not.toBeInTheDocument();

    const req = calls.find((c) => c.path.endsWith('/connect-invites'));
    expect(req?.query.get('page')).toBe('1');
    expect(req?.query.get('pageSize')).toBe('20');
  });

  it('[CON-09.3] a página fica na URL e muda a consulta', async () => {
    const { calls } = mockApi(handlers(() => json({ ...page([activeInvite], 45), page: 1 })));
    renderApp(URL_CONVITES);
    await invitesTable();

    await userEvent.click(screen.getByRole('button', { name: /Próxima/ }));
    await waitFor(() =>
      expect(calls.some((c) => c.path.endsWith('/connect-invites') && c.query.get('page') === '2')).toBe(
        true,
      ),
    );
  });

  it('[CON-09.1] [CON-09.6] [CON-09.2] cria com as redes e a validade padrão 7 e mostra o link uma vez', async () => {
    const created: ConnectInviteCreated = { invite: activeInvite, url: URL_LINK };
    const { calls } = mockApi(
      handlers(() => json(page([])), {
        extra: { [`POST ${base}/connect-invites`]: () => json(created, 201) },
      }),
    );
    renderApp(URL_CONVITES);
    const user = userEvent.setup();

    await user.click((await screen.findAllByRole('button', { name: 'Novo convite' }))[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Novo convite' });
    const days = within(dialog).getByLabelText('Validade em dias');
    expect(days).toHaveValue(7);
    expect(days).toHaveAttribute('min', '1');
    expect(days).toHaveAttribute('max', '30');

    await user.click(within(dialog).getByRole('checkbox', { name: 'Instagram' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Facebook' }));
    await user.click(within(dialog).getByRole('button', { name: 'Criar convite' }));

    const done = await screen.findByRole('dialog', { name: 'Convite criado' });
    const post = calls.find((c) => c.method === 'POST');
    expect(post?.body).toEqual({ platforms: ['FACEBOOK', 'INSTAGRAM'], validityDays: 7 });
    expect(within(done).getByRole('textbox', { name: 'Link do convite' })).toHaveValue(URL_LINK);
    expect(within(done).getByText('Copie agora: este link não será mostrado de novo.')).toBeInTheDocument();

    await user.click(within(done).getByRole('button', { name: 'Copiar' }));
    expect(await navigator.clipboard.readText()).toBe(URL_LINK);
    expect(within(done).getByRole('button', { name: 'Copiado' })).toBeInTheDocument();

    // Fechou, o link some: não está em lugar nenhum da tela nem pode ser reaberto.
    await user.click(within(done).getByRole('button', { name: 'Concluir' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.body.innerHTML).not.toContain('token=');
    await user.click((await screen.findAllByRole('button', { name: 'Novo convite' }))[0]!);
    expect(await screen.findByRole('dialog', { name: 'Novo convite' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Link do convite' })).not.toBeInTheDocument();
  });

  it('[CON-09.1] pede ao menos uma rede antes de enviar', async () => {
    const { calls } = mockApi(handlers(() => json(page([]))));
    renderApp(URL_CONVITES);
    const user = userEvent.setup();

    await user.click((await screen.findAllByRole('button', { name: 'Novo convite' }))[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Novo convite' });
    await user.click(within(dialog).getByRole('button', { name: 'Criar convite' }));

    expect(await within(dialog).findByText('Escolha ao menos uma rede.')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it.each(['0', '31', '2.5', ''])(
    '[CON-09.6] [CON-09.7] validade "%s" fora de 1–30 não é enviada',
    async (value) => {
      const { calls } = mockApi(handlers(() => json(page([]))));
      renderApp(URL_CONVITES);
      const user = userEvent.setup();

      await user.click((await screen.findAllByRole('button', { name: 'Novo convite' }))[0]!);
      const dialog = await screen.findByRole('dialog', { name: 'Novo convite' });
      await user.click(within(dialog).getByRole('checkbox', { name: 'YouTube' }));
      const days = within(dialog).getByLabelText('Validade em dias');
      await user.clear(days);
      if (value) await user.type(days, value);
      await user.click(within(dialog).getByRole('button', { name: 'Criar convite' }));

      expect(await within(dialog).findByText('Use um número inteiro de 1 a 30.')).toBeInTheDocument();
      expect(days).toHaveAttribute('aria-invalid', 'true');
      expect(calls.some((c) => c.method === 'POST')).toBe(false);
    },
  );

  it('[CON-09.7] VALIDATION_ERROR da API aparece no diálogo', async () => {
    mockApi(
      handlers(() => json(page([])), {
        extra: {
          [`POST ${base}/connect-invites`]: () =>
            apiError(400, 'VALIDATION_ERROR', 'A validade precisa ficar entre 1 e 30 dias.'),
        },
      }),
    );
    renderApp(URL_CONVITES);
    const user = userEvent.setup();

    await user.click((await screen.findAllByRole('button', { name: 'Novo convite' }))[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Novo convite' });
    await user.click(within(dialog).getByRole('checkbox', { name: 'TikTok' }));
    await user.click(within(dialog).getByRole('button', { name: 'Criar convite' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'A validade precisa ficar entre 1 e 30 dias.',
    );
  });

  it('[CON-09.4] revogar pede confirmação, chama a API e atualiza a lista', async () => {
    let current = [activeInvite];
    const { calls } = mockApi(
      handlers(() => json(page(current)), {
        extra: {
          [`POST ${base}/connect-invites/${activeInvite.id}/revoke`]: () => {
            current = [{ ...activeInvite, status: 'REVOKED' }];
            return json(current[0]);
          },
        },
      }),
    );
    renderApp(URL_CONVITES);
    const user = userEvent.setup();
    await invitesTable();

    await user.click(screen.getByRole('button', { name: /Revogar/ }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Revogar este convite?' });
    expect(confirm).toHaveTextContent('O link deixa de funcionar na hora');
    expect(calls.some((c) => c.path.endsWith('/revoke'))).toBe(false);

    await user.click(within(confirm).getByRole('button', { name: 'Revogar' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(calls.filter((c) => c.path.endsWith('/revoke'))).toHaveLength(1);
    expect(await screen.findByText('Revogado')).toBeInTheDocument();
    expect(toastSuccess).toHaveBeenCalledWith('Convite revogado. O link deixou de funcionar.');
  });

  it('[CON-09.4] cancelar a confirmação não revoga', async () => {
    const { calls } = mockApi(handlers(() => json(page([activeInvite]))));
    renderApp(URL_CONVITES);
    const user = userEvent.setup();
    await invitesTable();

    await user.click(screen.getByRole('button', { name: /Revogar/ }));
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(calls.some((c) => c.path.endsWith('/revoke'))).toBe(false);
  });

  it.each<LocationRole>(['EDITOR', 'VIEWER'])(
    '[CON-09.1] sem SOCIAL_ACCOUNTS_MANAGE (%s) a aba não aparece, nem pela URL',
    async (role) => {
      const { calls } = mockApi(handlers(() => json(page([activeInvite])), { role }));
      renderApp(URL_CONVITES);

      expect(await screen.findByRole('heading', { level: 1, name: 'Contas conectadas' })).toBeInTheDocument();
      expect(await screen.findByRole('heading', { name: 'Nenhuma conta conectada' })).toBeInTheDocument();
      expect(screen.queryByRole('tab', { name: 'Convites' })).not.toBeInTheDocument();
      expect(screen.queryByRole('table', { name: 'Convites da sub-conta' })).not.toBeInTheDocument();
      expect(calls.some((c) => c.path.endsWith('/connect-invites'))).toBe(false);
    },
  );

  it('[CON-09.3] estado vazio, carregando e erro com texto', async () => {
    let fail = true;
    mockApi(
      handlers(() => (fail ? apiError(503, 'SERVICE_UNAVAILABLE', 'Serviço indisponível') : json(page([])))),
    );
    renderApp(URL_CONVITES);

    expect(await screen.findByRole('status')).toHaveTextContent('Carregando');
    expect(await screen.findByRole('alert')).toHaveTextContent('Serviço indisponível');
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('heading', { name: 'Nenhum convite' })).toBeInTheDocument();
  });

  it('[CON-NF7] a aba de convites e o diálogo não têm violações de acessibilidade', async () => {
    mockApi(handlers(() => json(page([activeInvite, expiredInvite, revokedInvite]))));
    const { container } = renderApp(URL_CONVITES);
    await invitesTable();
    const rules = { rules: { 'color-contrast': { enabled: false } } };
    expect((await axe(container, rules)).violations.map((v) => v.id)).toEqual([]);

    await userEvent.click(screen.getAllByRole('button', { name: 'Novo convite' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Novo convite' });
    expect((await axe(dialog, rules)).violations.map((v) => v.id)).toEqual([]);
  });

  it('[CON-NF7] as abas funcionam pelo teclado', async () => {
    mockApi(handlers(() => json(page([activeInvite]))));
    renderApp(`/l/${LOCATION_A}/contas`);
    const user = userEvent.setup();

    const contas = await screen.findByRole('tab', { name: 'Contas' });
    expect(contas).toHaveAttribute('aria-selected', 'true');
    act(() => contas.focus());
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Convites' })).toHaveFocus();
    expect(await invitesTable()).toBeInTheDocument();
  });
});
