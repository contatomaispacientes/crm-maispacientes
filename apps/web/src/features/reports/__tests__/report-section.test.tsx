import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import type {
  LocationDto,
  LocationRole,
  Paginated,
  ReportSettingsResponse as ReportSettings,
  SocialAccountDto,
} from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';
import { LastDelivery } from '../report-section';

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const base = `/locations/${LOCATION_A}`;
const PAGE = `/l/${LOCATION_A}/estatisticas`;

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

const SETTINGS: ReportSettings = {
  enabled: true,
  recipients: ['dra@clinica.com', 'secretaria@clinica.com'],
  lastDelivery: {
    month: '2026-11',
    kind: 'AUTO',
    status: 'SENT',
    sentAt: '2026-12-01T11:00:00.000Z',
    failedAt: null,
  },
};

const pdf = () =>
  new Response(new Blob(['%PDF-1.7'], { type: 'application/pdf' }), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'attachment; filename="relatorio-clinica-alfa-2026-10.pdf"',
    },
  });

/** As rotas de métricas ficam sem handler (501): a seção do relatório não depende delas. */
function setup({
  role = 'MANAGER',
  settings = SETTINGS,
  handlers = {},
}: {
  role?: LocationRole;
  settings?: ReportSettings;
  handlers?: Record<string, (req: MockRequest) => Response>;
} = {}) {
  const loc = location(LOCATION_A, 'Clínica Alfa', role);
  return mockApi({
    [`GET ${base}`]: () => json(loc),
    'GET /locations': () =>
      json({ items: [loc], page: 1, pageSize: 50, total: 1 } satisfies Paginated<LocationDto>),
    [`GET ${base}/social-accounts`]: () => json([instagram]),
    [`GET ${base}/integration-status`]: () =>
      json({ counts: { ACTIVE: 1, NEEDS_REAUTH: 0, DISCONNECTED: 0 }, actionRequired: [] }),
    [`GET ${base}/report-settings`]: () => json(settings),
    [`GET ${base}/reports/monthly`]: () => pdf(),
    ...handlers,
  });
}

const section = () => screen.findByRole('region', { name: 'Relatório mensal' });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
  signIn('OWNER');
  toast.error.mockReset();
  toast.success.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Relatório mensal: baixar o PDF', () => {
  it('[REL-03.1] lista o mês corrente e os 12 anteriores em pt-BR, com o mês passado escolhido', async () => {
    setup();
    renderApp(PAGE);
    const select = within(await section()).getByRole('combobox', { name: 'Mês do relatório' });
    const options = within(select).getAllByRole('option');
    expect(options).toHaveLength(13);
    expect(options[0]).toHaveTextContent('dezembro de 2026 (até hoje)');
    expect(options[12]).toHaveTextContent('dezembro de 2025');
    expect(select).toHaveValue('2026-11');
  });

  it('[REL-03.1] "Baixar PDF" baixa o mês escolhido com o token e o nome do servidor', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    // O jsdom não tem `createObjectURL`.
    const blobs: Blob[] = [];
    Object.assign(URL, {
      createObjectURL: (blob: Blob) => {
        blobs.push(blob);
        return 'blob:relatorio';
      },
      revokeObjectURL: () => {},
    });
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    renderApp(PAGE);
    const region = await section();
    await user.selectOptions(within(region).getByRole('combobox', { name: 'Mês do relatório' }), '2026-10');
    await user.click(within(region).getByRole('button', { name: 'Baixar PDF' }));

    await waitFor(() => expect(names).toEqual(['relatorio-clinica-alfa-2026-10.pdf']));
    const call = calls.find((c) => c.path === `${base}/reports/monthly`)!;
    expect(Object.fromEntries(call.query)).toEqual({ month: '2026-10' });
    expect(call.token).toBe('token-1');
    expect(blobs[0]?.size).toBeGreaterThan(0);
  });

  it('[REL-03.1] erro ao gerar o PDF aparece em aviso', async () => {
    const user = userEvent.setup();
    setup({
      handlers: { [`GET ${base}/reports/monthly`]: () => apiError(429, 'RATE_LIMITED', 'Limite') },
    });
    renderApp(PAGE);
    await user.click(within(await section()).getByRole('button', { name: 'Baixar PDF' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Muitas tentativas seguidas. Aguarde um instante.'),
    );
  });
});

describe('Relatório mensal: envio automático', () => {
  it('[REL-04.1] carrega as configurações e salva o envio com os e-mails', async () => {
    const user = userEvent.setup();
    const saved: ReportSettings = {
      ...SETTINGS,
      recipients: ['dra@clinica.com', 'secretaria@clinica.com', 'gestor@clinica.com'],
    };
    const { calls } = setup({ handlers: { [`PUT ${base}/report-settings`]: () => json(saved) } });
    renderApp(PAGE);
    const region = await section();

    expect(
      await within(region).findByRole('switch', { name: /Enviar o relatório por e-mail/ }),
    ).toBeChecked();
    expect(within(region).getByRole('textbox', { name: 'E-mail 1' })).toHaveValue('dra@clinica.com');
    expect(within(region).getByRole('textbox', { name: 'E-mail 2' })).toHaveValue('secretaria@clinica.com');
    expect(within(region).getByText('Enviado todo dia 1º às 08:00 com o mês anterior.')).toBeInTheDocument();

    await user.click(within(region).getByRole('button', { name: 'Adicionar e-mail' }));
    await user.type(within(region).getByRole('textbox', { name: 'E-mail 3' }), ' gestor@clinica.com ');
    await user.click(within(region).getByRole('button', { name: 'Salvar' }));

    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
        enabled: true,
        recipients: ['dra@clinica.com', 'secretaria@clinica.com', 'gestor@clinica.com'],
      }),
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Envio automático salvo.'));
  });

  it('[REL-04.1] desligar e remover um e-mail vai no PUT', async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      handlers: { [`PUT ${base}/report-settings`]: (req) => json({ ...SETTINGS, ...(req.body as object) }) },
    });
    renderApp(PAGE);
    const region = await section();
    await user.click(await within(region).findByRole('switch', { name: /Enviar o relatório/ }));
    await user.click(within(region).getByRole('button', { name: 'Remover o e-mail 1' }));
    await user.click(within(region).getByRole('button', { name: 'Salvar' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
        enabled: false,
        recipients: ['secretaria@clinica.com'],
      }),
    );
  });

  it('[REL-04.1] e-mail inválido, repetido ou lista vazia com o envio ligado não salvam', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    renderApp(PAGE);
    const region = await section();
    const first = await within(region).findByRole('textbox', { name: 'E-mail 1' });

    await user.clear(first);
    await user.type(first, 'não-é-email');
    await user.clear(within(region).getByRole('textbox', { name: 'E-mail 2' }));
    await user.type(within(region).getByRole('textbox', { name: 'E-mail 2' }), 'não-é-email');
    await user.click(within(region).getByRole('button', { name: 'Salvar' }));
    expect(within(region).getAllByText('Digite um e-mail válido.')).toHaveLength(2);
    expect(first).toHaveAttribute('aria-invalid', 'true');

    await user.clear(first);
    await user.type(first, 'dra@clinica.com');
    await user.clear(within(region).getByRole('textbox', { name: 'E-mail 2' }));
    await user.type(within(region).getByRole('textbox', { name: 'E-mail 2' }), 'DRA@clinica.com');
    await user.click(within(region).getByRole('button', { name: 'Salvar' }));
    expect(within(region).getByText('Este e-mail já está na lista.')).toBeInTheDocument();

    await user.click(within(region).getByRole('button', { name: 'Remover o e-mail 2' }));
    await user.click(within(region).getByRole('button', { name: 'Remover o e-mail 1' }));
    await user.click(within(region).getByRole('button', { name: 'Salvar' }));
    expect(within(region).getByText('Informe ao menos um e-mail para ligar o envio.')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('[REL-04.1] aceita no máximo 5 e-mails', async () => {
    const user = userEvent.setup();
    setup();
    renderApp(PAGE);
    const region = await section();
    const add = await within(region).findByRole('button', { name: 'Adicionar e-mail' });
    await user.click(add);
    await user.click(add);
    await user.click(add);
    expect(within(region).getAllByRole('textbox', { name: /^E-mail \d$/ })).toHaveLength(5);
    expect(add).toBeDisabled();
  });

  it('[REL-04.1] sem REPORTS_MANAGE as configurações são só leitura', async () => {
    signIn('MEMBER');
    setup({ role: 'VIEWER' });
    renderApp(PAGE);
    const region = await section();
    expect(await within(region).findByText('dra@clinica.com')).toBeInTheDocument();
    expect(within(region).getByText('ligado')).toBeInTheDocument();
    expect(within(region).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(region).queryByRole('switch')).not.toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: 'Salvar' })).not.toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: 'Enviar agora' })).not.toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'Baixar PDF' })).toBeEnabled();
  });
});

describe('Relatório mensal: enviar agora e último envio', () => {
  it('[REL-04.4] "Enviar agora" confirma e envia o mês escolhido', async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      handlers: {
        [`POST ${base}/reports/monthly/send`]: () => json({ deliveryId: 'd1' }, 202),
      },
    });
    renderApp(PAGE);
    const region = await section();
    await user.selectOptions(within(region).getByRole('combobox', { name: 'Mês do relatório' }), '2026-09');
    await user.click(within(region).getByRole('button', { name: 'Enviar agora' }));

    const dialog = screen.getByRole('alertdialog', { name: 'Enviar o relatório de setembro de 2026?' });
    await user.click(within(dialog).getByRole('button', { name: 'Enviar' }));

    await waitFor(() =>
      expect(calls.find((c) => c.path === `${base}/reports/monthly/send`)?.body).toEqual({
        month: '2026-09',
      }),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Relatório de setembro de 2026 na fila de envio.'),
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('[REL-04.4] sem destinos, mostra o erro REPORT_NO_RECIPIENTS', async () => {
    const user = userEvent.setup();
    setup({
      settings: { enabled: false, recipients: [], lastDelivery: null },
      handlers: {
        [`POST ${base}/reports/monthly/send`]: () => apiError(409, 'REPORT_NO_RECIPIENTS', 'Sem destinos'),
      },
    });
    renderApp(PAGE);
    await user.click(within(await section()).getByRole('button', { name: 'Enviar agora' }));
    const dialog = screen.getByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Enviar' }));
    expect(
      await within(dialog).findByText('Cadastre ao menos um e-mail de destino antes de enviar o relatório.'),
    ).toBeInTheDocument();
  });

  it('[REL-04.5] mostra o último envio na tela', async () => {
    setup();
    renderApp(PAGE);
    expect(await within(await section()).findByTestId('report-last-delivery')).toHaveTextContent(
      'Último envio: novembro de 2026 · enviado em 01/12 às 08:00',
    );
  });

  it('[REL-04.5] último envio: enviado, falhou, enviando e nenhum', () => {
    const tz = 'America/Sao_Paulo';
    const { rerender } = render(
      <LastDelivery
        timeZone={tz}
        delivery={{
          month: '2026-11',
          kind: 'AUTO',
          status: 'SENT',
          sentAt: '2026-12-01T11:00:00.000Z',
          failedAt: null,
        }}
      />,
    );
    const text = () => screen.getByTestId('report-last-delivery');
    expect(text()).toHaveTextContent('Último envio: novembro de 2026 · enviado em 01/12 às 08:00');

    rerender(
      <LastDelivery
        timeZone={tz}
        delivery={{
          month: '2026-11-01',
          kind: 'AUTO',
          status: 'FAILED',
          sentAt: null,
          failedAt: '2026-12-01T11:21:00.000Z',
        }}
      />,
    );
    expect(text()).toHaveTextContent('Último envio: novembro de 2026 · falhou em 01/12 às 08:21');
    expect(text()).toHaveClass('text-destructive');

    rerender(
      <LastDelivery
        timeZone={tz}
        delivery={{ month: '2026-10', kind: 'MANUAL', status: 'PENDING', sentAt: null, failedAt: null }}
      />,
    );
    expect(text()).toHaveTextContent('Último envio: outubro de 2026 · enviando…');

    rerender(<LastDelivery timeZone={tz} delivery={null} />);
    expect(text()).toHaveTextContent('Nenhum relatório enviado ainda.');
  });

  it('[REL-04.1] a seção não tem violações de acessibilidade (axe)', async () => {
    setup();
    const { container } = renderApp(PAGE);
    await within(await section()).findByRole('switch');
    const { violations } = await axe(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations).toEqual([]);
  });
});
