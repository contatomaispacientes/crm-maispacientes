import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import {
  IMPORT_TEMPLATE_CSV,
  type ImportCommitResponse,
  type ImportListResponse,
  type ImportPreviewResponse,
  type ImportRowData,
  type ImportSummary,
  type IntegrationStatus,
  type LocationDto,
  type LocationRole,
  type Paginated,
} from '@crmsociais/shared';
import { json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const base = `/locations/${LOCATION_A}`;
const PAGE = `/l/${LOCATION_A}/importar`;
const ACCOUNT_IG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const IMPORT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const noAttention: IntegrationStatus = {
  counts: { ACTIVE: 1, NEEDS_REAUTH: 0, DISCONNECTED: 0 },
  actionRequired: [],
};

const CSV_OK =
  'data;hora;contas;legenda;primeiro_comentario;formato\r\n' +
  '20/01/2027;09:00;@clinica;Dica de verão;;foto\r\n' +
  '21/01/2027;10:30;@clinica;Consulta de rotina;;\r\n' +
  '32/01/2027;10:30;@desconhecida;Linha ruim;;gif\r\n';

/** Prévia que a api devolveria para `CSV_OK`: duas válidas e a última com erro em três campos. */
function previewOf(rows: ImportRowData[]): ImportPreviewResponse {
  return {
    rows: rows.map((row) =>
      row.caption === 'Linha ruim'
        ? {
            line: row.line,
            ok: false,
            errors: [
              { field: 'date', message: 'Data inválida' },
              { field: 'accounts', message: 'Conta “desconhecida” não encontrada' },
              { field: 'format', message: 'Formato não aceito' },
            ],
            at: null,
            accountIds: [],
            format: null,
          }
        : {
            line: row.line,
            ok: true,
            errors: [],
            at: row.date === '20/01/2027' ? '2027-01-20T12:00:00.000Z' : '2027-01-21T13:30:00.000Z',
            accountIds: [ACCOUNT_IG],
            format: row.format === 'foto' ? 'PHOTO' : null,
          },
    ),
  };
}

const recent = (overrides: Partial<ImportSummary> = {}): ImportSummary => ({
  id: IMPORT_ID,
  fileName: 'dezembro.csv',
  mode: 'DRAFTS',
  rowCount: 12,
  createdCount: 10,
  scheduledCount: 0,
  createdBy: { id: 'u1', name: 'Ana Souza' },
  createdAt: '2026-12-14T12:00:00.000Z',
  undoneAt: null,
  ...overrides,
});

function setup({
  role = 'MANAGER',
  items = [] as ImportSummary[],
}: { role?: LocationRole; items?: ImportSummary[] } = {}) {
  if (role !== 'MANAGER') signIn('MEMBER');
  const loc = location(LOCATION_A, 'Clínica Alfa', role);
  return mockApi({
    [`GET ${base}`]: () => json(loc),
    'GET /locations': () =>
      json({ items: [loc], page: 1, pageSize: 50, total: 1 } satisfies Paginated<LocationDto>),
    [`GET ${base}/social-accounts`]: () => json([]),
    [`GET ${base}/integration-status`]: () => json(noAttention),
    [`GET ${base}/imports`]: () => json({ items } satisfies ImportListResponse),
    [`POST ${base}/imports/preview`]: (req) => json(previewOf((req.body as { rows: ImportRowData[] }).rows)),
    [`POST ${base}/imports`]: (req) => {
      const { rows, mode } = req.body as { rows: ImportRowData[]; mode: string };
      const scheduled = mode === 'SCHEDULE_READY' ? 1 : 0;
      return json({
        importId: IMPORT_ID,
        created: rows.length,
        scheduled,
        drafts: rows.length - scheduled,
      } satisfies ImportCommitResponse);
    },
    [`POST ${base}/imports/${IMPORT_ID}/undo`]: () => json({ removed: 8, kept: 2 }),
    [`GET ${base}/posts`]: () => json({ items: [], page: 1, pageSize: 50, total: 0 }),
    [`GET ${base}/posts/calendar`]: () => json({ items: [], truncated: false }),
  });
}

const csvFile = (content: string | Uint8Array<ArrayBuffer>, name = 'janeiro.csv') =>
  new File([content], name, { type: 'text/csv' });

/** Bytes em Windows-1252 (as letras acentuadas do português são as mesmas do Latin-1). */
const windows1252 = (text: string) => Uint8Array.from([...text].map((char) => char.charCodeAt(0)));

const callsTo = (calls: MockRequest[], method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path);

async function openPage() {
  renderApp(PAGE);
  return screen.findByLabelText('Arquivo CSV');
}

async function chooseFile(user: ReturnType<typeof userEvent.setup>, file: File) {
  const input = await openPage();
  await user.upload(input, file);
}

const review = () => screen.findByRole('region', { name: 'Revisão da importação' });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
  signIn('OWNER');
  toast.success.mockReset();
  toast.error.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Importação CSV: arquivo e revisão (LOP-04.1, LOP-04.2)', () => {
  it('[LOP-04.1] [LOP-04.2] arquivo válido vai à prévia e mostra cada linha com o resumo', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await chooseFile(user, csvFile(CSV_OK));

    const section = await review();
    expect(within(section).getByText('2 válidas, 1 com erro')).toBeInTheDocument();
    const [preview] = callsTo(calls, 'POST', `${base}/imports/preview`);
    expect((preview!.body as { rows: ImportRowData[] }).rows).toEqual([
      expect.objectContaining({ line: 2, date: '20/01/2027', time: '09:00', accounts: '@clinica' }),
      expect.objectContaining({ line: 3, caption: 'Consulta de rotina', format: '' }),
      expect.objectContaining({ line: 4, caption: 'Linha ruim' }),
    ]);

    const rows = within(section).getAllByRole('row');
    expect(rows).toHaveLength(4);
    expect(within(rows[1]!).getByText('20/01/2027 09:00')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Dica de verão')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Foto')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Válida')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('Padrão da rede')).toBeInTheDocument();
  });

  it('[LOP-04.2] linha com erro mostra o erro de cada campo em vermelho', async () => {
    const user = userEvent.setup();
    setup();
    await chooseFile(user, csvFile(CSV_OK));

    const rows = within(await review()).getAllByRole('row');
    const bad = rows[3]!;
    expect(within(bad).getByText('Data inválida')).toBeInTheDocument();
    expect(within(bad).getByText('Conta “desconhecida” não encontrada')).toBeInTheDocument();
    expect(within(bad).getByText('Formato não aceito')).toBeInTheDocument();
    expect(within(bad).getByText('32/01/2027 10:30')).toHaveClass('text-destructive');
    expect(within(bad).getByText('@desconhecida')).toHaveClass('text-destructive');
    expect(within(bad).getByText('Linha ruim')).not.toHaveClass('text-destructive');
  });

  it('[LOP-04.3] coluna obrigatória faltando recusa o arquivo inteiro, sem linhas nem prévia', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await chooseFile(user, csvFile('data;hora;legenda\r\n20/01/2027;09:00;Sem contas\r\n'));

    expect(await screen.findByRole('alert')).toHaveTextContent('Faltam colunas obrigatórias: contas');
    expect(screen.queryByRole('region', { name: 'Revisão da importação' })).not.toBeInTheDocument();
    expect(callsTo(calls, 'POST', `${base}/imports/preview`)).toHaveLength(0);
  });

  it('[LOP-04.3] arquivo acima de 1 MB é recusado com a mensagem', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await chooseFile(user, csvFile('a'.repeat(1_048_577)));

    expect(await screen.findByRole('alert')).toHaveTextContent('O arquivo pode ter no máximo 1 MB');
    expect(callsTo(calls, 'POST', `${base}/imports/preview`)).toHaveLength(0);
  });

  it('[LOP-04.1] arquivo do Excel em Windows-1252 é lido com os acentos certos', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    const text =
      'Data;Hora;Contas;Legenda;Primeiro comentário\r\n20/01/2027;09:00;@clinica;Promoção de verão;Ótimo\r\n';
    await chooseFile(user, csvFile(windows1252(text)));

    await review();
    const [preview] = callsTo(calls, 'POST', `${base}/imports/preview`);
    expect((preview!.body as { rows: ImportRowData[] }).rows[0]).toMatchObject({
      caption: 'Promoção de verão',
      firstComment: 'Ótimo',
    });
    expect(screen.getByText('Promoção de verão')).toBeInTheDocument();
  });

  it('[LOP-04.2] a tela de revisão não tem violações de acessibilidade', async () => {
    const user = userEvent.setup();
    setup({ items: [recent()] });
    await chooseFile(user, csvFile(CSV_OK));
    await review();
    await screen.findByText('dezembro.csv');
    const { violations } = await axe(document.body, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((v) => v.id)).toEqual([]);
  });
});

describe('Importação CSV: envio (LOP-04.4)', () => {
  it('[LOP-04.4] envia só as linhas válidas como rascunhos e mostra o resultado com link ao calendário', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    const { router } = renderApp(PAGE);
    await user.upload(await screen.findByLabelText('Arquivo CSV'), csvFile(CSV_OK));
    await review();

    expect(screen.getByRole('radio', { name: /Rascunhos/ })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Importar 2 posts' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const [commit] = callsTo(calls, 'POST', `${base}/imports`);
    const body = commit!.body as { fileName: string; mode: string; rows: ImportRowData[] };
    expect(body.fileName).toBe('janeiro.csv');
    expect(body.mode).toBe('DRAFTS');
    expect(body.rows.map((row) => row.line)).toEqual([2, 3]);

    const [message, options] = toast.success.mock.calls[0] as [
      string,
      { action: { label: string; onClick: () => void } },
    ];
    expect(message).toBe('2 posts importados.');
    expect(options.action.label).toBe('Ver no calendário');
    options.action.onClick();
    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/calendario`));
    expect(router.state.location.search).toBe('?visao=mes&data=2027-01-20');
  });

  it('[LOP-04.4] [LOP-05.1] no modo "Agendar os prontos" o envio leva o modo e o resumo conta os agendados', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await chooseFile(user, csvFile(CSV_OK));
    await review();

    await user.click(screen.getByRole('radio', { name: /Agendar os prontos/ }));
    await user.click(screen.getByRole('button', { name: 'Importar 2 posts' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect((callsTo(calls, 'POST', `${base}/imports`)[0]!.body as { mode: string }).mode).toBe(
      'SCHEDULE_READY',
    );
    expect(toast.success.mock.calls[0]![0]).toBe('2 posts importados. 1 agendados, 1 como rascunho.');
  });

  it('[LOP-05.1] sem POSTS_PUBLISH (EDITOR) o modo "Agendar os prontos" não aparece', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ role: 'EDITOR' });
    await chooseFile(user, csvFile(CSV_OK));
    await review();

    expect(screen.queryByRole('radio', { name: /Agendar os prontos/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Importar 2 posts' }));
    await waitFor(() => expect(callsTo(calls, 'POST', `${base}/imports`)).toHaveLength(1));
    expect((callsTo(calls, 'POST', `${base}/imports`)[0]!.body as { mode: string }).mode).toBe('DRAFTS');
  });
});

describe('Importações recentes e desfazer (LOP-04.5, LOP-04.6)', () => {
  it('[LOP-04.5] lista as importações recentes com arquivo, quem, modo e contagens', async () => {
    setup({
      items: [recent(), recent({ id: 'c1', fileName: 'antigo.csv', undoneAt: '2026-12-14T13:00:00.000Z' })],
    });
    await openPage();

    const list = screen.getByRole('region', { name: 'Importações recentes' });
    const row = (await within(list).findByText('dezembro.csv')).closest('tr')!;
    expect(within(row).getByText('Ana Souza')).toBeInTheDocument();
    expect(within(row).getByText('Rascunhos')).toBeInTheDocument();
    expect(within(row).getByText('12')).toBeInTheDocument();
    const undone = within(list).getByText('antigo.csv').closest('tr')!;
    expect(within(undone).getByText('Desfeita')).toBeInTheDocument();
    expect(within(undone).queryByRole('button')).not.toBeInTheDocument();
  });

  it('[LOP-04.6] desfazer pede confirmação e informa apagados e os que ficaram', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ items: [recent()] });
    await openPage();

    await user.click(await screen.findByRole('button', { name: 'Desfazer a importação dezembro.csv' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(callsTo(calls, 'POST', `${base}/imports/${IMPORT_ID}/undo`)).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Desfazer importação' }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('8 posts apagados. 2 posts ficaram por já ter saído.'),
    );
    expect(callsTo(calls, 'POST', `${base}/imports/${IMPORT_ID}/undo`)).toHaveLength(1);
  });
});

describe('Baixar modelo (LOP-04.7)', () => {
  it('[LOP-04.7] "Baixar modelo" gera o CSV de exemplo para download', async () => {
    const user = userEvent.setup();
    setup();
    const created: Blob[] = [];
    // O jsdom não tem `createObjectURL`.
    Object.assign(URL, {
      createObjectURL: (blob: Blob) => {
        created.push(blob);
        return 'blob:modelo';
      },
      revokeObjectURL: () => {},
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await openPage();

    await user.click(screen.getByRole('button', { name: 'Baixar modelo' }));

    expect(click).toHaveBeenCalledTimes(1);
    const anchor = click.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toBe('modelo-importacao.csv');
    expect(created).toHaveLength(1);
    const text = new TextDecoder().decode(await created[0]!.arrayBuffer());
    expect(text).toBe(IMPORT_TEMPLATE_CSV);
  });
});

describe('Botão na barra do calendário', () => {
  it('[LOP-04.1] "Importar CSV" aparece para quem cria rascunhos e leva à importação', async () => {
    const user = userEvent.setup();
    setup();
    const { router } = renderApp(`/l/${LOCATION_A}/calendario?visao=lista&data=2026-12-14`);

    await user.click(await screen.findByRole('link', { name: 'Importar CSV' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(PAGE));
  });

  it('[LOP-05.1] VIEWER não vê o botão "Importar CSV"', async () => {
    setup({ role: 'VIEWER' });
    renderApp(`/l/${LOCATION_A}/calendario?visao=lista&data=2026-12-14`);

    await screen.findByRole('heading', { name: 'Calendário' });
    expect(screen.queryByRole('link', { name: 'Importar CSV' })).not.toBeInTheDocument();
  });
});

describe('importação: categoria e tags (spec 12)', () => {
  it('[CAT-03.4] a revisão mostra as colunas Categoria e Tags, com o erro da categoria na linha', async () => {
    const user = userEvent.setup();
    const csv =
      'data;hora;contas;legenda;primeiro_comentario;formato;categoria;tags\r\n' +
      '20/01/2027;09:00;@clinica;Dica de verão;;foto;Dica de saúde;#verão|cardiologia|Verão\r\n' +
      '21/01/2027;10:30;@clinica;Consulta de rotina;;;Inexistente;\r\n';
    mockApi({
      [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa')),
      [`GET ${base}/social-accounts`]: () => json([]),
      [`GET ${base}/integration-status`]: () => json(noAttention),
      [`GET ${base}/imports`]: () => json({ items: [] } satisfies ImportListResponse),
      [`POST ${base}/imports/preview`]: () =>
        json({
          rows: [
            {
              line: 2,
              ok: true,
              errors: [],
              at: '2027-01-20T12:00:00.000Z',
              accountIds: [ACCOUNT_IG],
              format: 'PHOTO',
            },
            {
              line: 3,
              ok: false,
              errors: [{ field: 'category', message: 'Categoria “Inexistente” não encontrada' }],
              at: '2027-01-21T13:30:00.000Z',
              accountIds: [ACCOUNT_IG],
              format: null,
            },
          ],
        } satisfies ImportPreviewResponse),
    });
    await chooseFile(user, csvFile(csv));

    const table = within(await review()).getByRole('table');
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((th) => th.textContent);
    expect(headers).toEqual(expect.arrayContaining(['Categoria', 'Tags']));
    const [first, second] = within(table).getAllByRole('row').slice(1);
    expect(within(first!).getByText('Dica de saúde')).toBeInTheDocument();
    // Sem "#" e sem repetir pela chave (maiúsculas e acentos não diferenciam).
    expect(within(first!).getByText('verão, cardiologia')).toBeInTheDocument();
    expect(within(second!).getByText('Inexistente')).toHaveClass('text-destructive');
    expect(within(second!).getByText('Sem tags')).toBeInTheDocument();
    expect(within(second!).getByText(/Categoria “Inexistente” não encontrada/)).toBeInTheDocument();
  });
});
