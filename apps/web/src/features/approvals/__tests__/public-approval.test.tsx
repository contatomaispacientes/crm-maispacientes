import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import type { ApprovalInspectResponse, ApprovalPostView } from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { renderApp } from '@/test/render';
import { APPROVAL_TOKEN_KEY } from '../public-approval-api';

const TOKEN = `${'A'.repeat(22)}.${'B'.repeat(22)}.${'C'.repeat(43)}`;
const INVALID = 'Este link não é mais válido. Peça um novo à agência.';
const POST_1 = '11111111-aaaa-4aaa-8aaa-111111111111';
const POST_2 = '22222222-aaaa-4aaa-8aaa-222222222222';
const POST_3 = '33333333-aaaa-4aaa-8aaa-333333333333';

const post = (over: Partial<ApprovalPostView> & Pick<ApprovalPostView, 'id' | 'at'>): ApprovalPostView => ({
  version: 1,
  status: 'PENDING_CLIENT',
  targets: [
    {
      platform: 'INSTAGRAM',
      accountName: 'Dra. Alfa',
      accountAvatarUrl: null,
      format: 'PHOTO',
      caption: 'Dica de saúde do dia',
      firstComment: 'Agende pelo link da bio',
    },
  ],
  media: [{ url: 'http://media.test/foto.jpg', kind: 'IMAGE', width: 1080, height: 1080 }],
  lastClientComment: null,
  ...over,
});

const page = (posts: ApprovalPostView[]): ApprovalInspectResponse => ({
  agencyName: 'Mais Pacientes',
  locationName: 'Clínica Alfa',
  timezone: 'America/Sao_Paulo',
  fromDate: '2027-01-01',
  toDate: '2027-01-31',
  clientName: 'Dra. Ana',
  posts,
  counts: {
    total: posts.length,
    approved: posts.filter((p) => p.status === 'APPROVED').length,
    pending: posts.filter((p) => p.status === 'PENDING_CLIENT').length,
    changesRequested: posts.filter((p) => p.status === 'CHANGES_REQUESTED').length,
  },
});

// 04/01 10:00 e 04/01 23:30 em São Paulo (o segundo já é 05/01 em UTC) e 06/01 09:00.
const first = post({ id: POST_1, at: '2027-01-04T13:00:00.000Z' });
const late = post({
  id: POST_2,
  at: '2027-01-05T02:30:00.000Z',
  status: 'APPROVED',
  targets: [
    {
      platform: 'FACEBOOK',
      accountName: 'Clínica Alfa',
      accountAvatarUrl: null,
      format: 'PHOTO',
      caption: 'Post já aprovado',
      firstComment: null,
    },
  ],
});
const other = post({
  id: POST_3,
  at: '2027-01-06T12:00:00.000Z',
  status: 'CHANGES_REQUESTED',
  lastClientComment: 'Trocar a foto',
});

type Handlers = Record<string, (req: MockRequest) => Response | Promise<Response>>;

function setup(extra: Handlers = {}, posts = [first, late, other]) {
  return mockApi({ 'POST /approval-links/inspect': () => json(page(posts)), ...extra });
}

/** O token nunca vai na URL de nenhuma requisição (só no corpo). */
function expectTokenOnlyInBodies(calls: MockRequest[]) {
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) {
    expect(call.method).toBe('POST');
    expect(call.path).not.toContain(TOKEN);
    expect(call.query.toString()).toBe('');
    expect(call.token).toBeNull();
    expect((call.body as { token?: string }).token).toBe(TOKEN);
  }
}

const card = (heading: RegExp) =>
  screen.getByRole('heading', { level: 3, name: heading }).closest('article')!;

beforeEach(() => sessionStorage.clear());

describe('página do cliente (/aprovar)', () => {
  it('[APR-03.9] o token sai do fragmento, fica só no sessionStorage e não vai na URL das requisições', async () => {
    const { calls } = setup();
    const { router } = renderApp(`/aprovar#${TOKEN}`);

    await screen.findByRole('heading', { level: 1, name: 'Posts de Clínica Alfa' });
    await waitFor(() => expect(router.state.location.hash).toBe(''));
    expect(router.state.location.pathname).toBe('/aprovar');
    expect(router.state.location.search).toBe('');
    expect(sessionStorage.getItem(APPROVAL_TOKEN_KEY)).toBe(TOKEN);
    expect(calls.map((c) => c.path)).toEqual(['/approval-links/inspect']);
    expectTokenOnlyInBodies(calls);
  });

  it('[APR-03.9] aceita também o formato #token= e recarrega pelo token guardado na aba', async () => {
    setup();
    renderApp(`/aprovar#token=${TOKEN}`);
    await screen.findByRole('heading', { level: 1, name: 'Posts de Clínica Alfa' });
    expect(sessionStorage.getItem(APPROVAL_TOKEN_KEY)).toBe(TOKEN);
  });

  it('[APR-03.4] mostra agência, sub-conta, período, progresso e os posts por dia no fuso da sub-conta', async () => {
    setup();
    renderApp(`/aprovar#${TOKEN}`);

    await screen.findByRole('heading', { level: 1, name: 'Posts de Clínica Alfa' });
    expect(screen.getAllByText(/Mais Pacientes/).length).toBeGreaterThan(0);
    expect(screen.getByText(/1 de janeiro de 2027 a 31 de janeiro de 2027/)).toBeInTheDocument();
    expect(screen.getByText('1 de 3 aprovados')).toBeInTheDocument();

    const days = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(days).toEqual(['Segunda-feira, 4 de janeiro', 'Quarta-feira, 6 de janeiro']);
    // O das 23:30 fica no dia 4 (fuso de São Paulo), não no dia 5 (UTC).
    const day4 = screen.getByRole('heading', { level: 2, name: /4 de janeiro/ }).closest('section')!;
    expect(within(day4).getByRole('heading', { level: 3, name: '10:00 · Instagram' })).toBeInTheDocument();
    expect(within(day4).getByRole('heading', { level: 3, name: '23:30 · Facebook' })).toBeInTheDocument();

    // Prévia como na rede: conta, legenda, mídia e primeiro comentário.
    const ig = card(/10:00/);
    expect(within(ig).getAllByText(/Dica de saúde do dia/).length).toBeGreaterThan(0);
    expect(within(ig).getByText('Agende pelo link da bio')).toBeInTheDocument();
    expect(within(ig).getByText('Aguardando sua aprovação')).toBeInTheDocument();
    expect(within(card(/23:30/)).getByText('Aprovado')).toBeInTheDocument();
    const changed = card(/09:00/);
    expect(within(changed).getByText('Ajuste pedido')).toBeInTheDocument();
    expect(within(changed).getByText('Trocar a foto')).toBeInTheDocument();

    // Só o post pendente tem ações.
    expect(within(ig).getByRole('button', { name: 'Aprovar' })).toBeEnabled();
    expect(within(card(/23:30/)).queryByRole('button', { name: 'Aprovar' })).not.toBeInTheDocument();
    expect(within(changed).queryByRole('button', { name: 'Pedir ajuste' })).not.toBeInTheDocument();
    // Nada interno: sem menu do app.
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('[APR-03.5] aprovar envia a versão vista e atualiza status e progresso', async () => {
    const { calls } = setup({
      'POST /approval-links/decisions': () => json({ ...first, status: 'APPROVED' }),
    });
    renderApp(`/aprovar#${TOKEN}`);
    await screen.findByText('1 de 3 aprovados');

    await userEvent.click(within(card(/10:00/)).getByRole('button', { name: 'Aprovar' }));

    expect(await screen.findByText('Post aprovado. Obrigado!')).toBeInTheDocument();
    expect(screen.getByText('2 de 3 aprovados')).toBeInTheDocument();
    expect(within(card(/10:00/)).getByText('Aprovado')).toBeInTheDocument();
    expect(within(card(/10:00/)).queryByRole('button', { name: 'Aprovar' })).not.toBeInTheDocument();
    expect(calls.find((c) => c.path === '/approval-links/decisions')?.body).toEqual({
      token: TOKEN,
      postId: POST_1,
      version: 1,
      decision: 'APPROVE',
    });
    expectTokenOnlyInBodies(calls);
  });

  it('[APR-03.5] pedir ajuste exige comentário de até 2.000 caracteres', async () => {
    const { calls } = setup({
      'POST /approval-links/decisions': () =>
        json({ ...first, status: 'CHANGES_REQUESTED', lastClientComment: 'Mudar o texto' }),
    });
    renderApp(`/aprovar#${TOKEN}`);
    await screen.findByText('1 de 3 aprovados');

    await userEvent.click(within(card(/10:00/)).getByRole('button', { name: 'Pedir ajuste' }));
    const box = screen.getByRole('textbox', { name: 'O que precisa mudar?' });
    expect(box).toHaveFocus();
    expect(box).toHaveAttribute('maxLength', '2000');

    await userEvent.click(screen.getByRole('button', { name: 'Enviar pedido de ajuste' }));
    expect(screen.getByText('Escreva o que precisa mudar.')).toBeInTheDocument();
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(calls.some((c) => c.path === '/approval-links/decisions')).toBe(false);

    await userEvent.type(box, 'Mudar o texto');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar pedido de ajuste' }));

    expect(await screen.findByText('Pedido de ajuste enviado à agência.')).toBeInTheDocument();
    expect(within(card(/10:00/)).getByText('Ajuste pedido')).toBeInTheDocument();
    expect(within(card(/10:00/)).getByText('Mudar o texto')).toBeInTheDocument();
    expect(calls.find((c) => c.path === '/approval-links/decisions')?.body).toEqual({
      token: TOKEN,
      postId: POST_1,
      version: 1,
      decision: 'REQUEST_CHANGES',
      comment: 'Mudar o texto',
    });
  });

  it('[APR-03.6] post mudado: avisa e recarrega a versão nova', async () => {
    let inspects = 0;
    const { calls } = setup({
      'POST /approval-links/inspect': () => {
        inspects += 1;
        const current =
          inspects === 1
            ? first
            : post({
                id: POST_1,
                at: first.at,
                version: 2,
                targets: [{ ...first.targets[0]!, caption: 'Legenda nova da equipe' }],
              });
        return json(page([current, late, other]));
      },
      'POST /approval-links/decisions': () => apiError(409, 'POST_VERSION_CONFLICT', 'Post mudou'),
    });
    renderApp(`/aprovar#${TOKEN}`);
    await screen.findByText('1 de 3 aprovados');

    await userEvent.click(within(card(/10:00/)).getByRole('button', { name: 'Aprovar' }));

    expect(await screen.findByText('Este post mudou. Veja a versão nova.')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(card(/10:00/)).getAllByText(/Legenda nova da equipe/).length).toBeGreaterThan(0),
    );
    expect(inspects).toBe(2);

    // A nova decisão vai com a versão nova.
    await userEvent.click(within(card(/10:00/)).getByRole('button', { name: 'Aprovar' }));
    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/approval-links/decisions').at(-1)?.body).toMatchObject({
        version: 2,
      }),
    );
  });

  it('[APR-03.7] link inválido mostra a mensagem única e apaga o token da aba', async () => {
    setup({ 'POST /approval-links/inspect': () => apiError(404, 'APPROVAL_LINK_INVALID', 'Link inválido') });
    renderApp(`/aprovar#${TOKEN}`);

    expect(await screen.findByText(INVALID)).toBeInTheDocument();
    expect(sessionStorage.getItem(APPROVAL_TOKEN_KEY)).toBeNull();
  });

  it('[APR-03.7] sem token ou com token malformado, a mesma mensagem, sem chamar a api', async () => {
    const { calls } = setup();
    renderApp('/aprovar#nada-disso');
    expect(await screen.findByText(INVALID)).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it('[APR-03.7] link revogado no meio da decisão mostra a mensagem única', async () => {
    setup({ 'POST /approval-links/decisions': () => apiError(404, 'APPROVAL_LINK_INVALID') });
    renderApp(`/aprovar#${TOKEN}`);
    await screen.findByText('1 de 3 aprovados');

    await userEvent.click(within(card(/10:00/)).getByRole('button', { name: 'Aprovar' }));
    expect(await screen.findByText(INVALID)).toBeInTheDocument();
  });

  it('[APR-03.9] sem violações de acessibilidade e operável pelo teclado', async () => {
    const { calls } = setup({
      'POST /approval-links/decisions': () => json({ ...first, status: 'APPROVED' }),
    });
    const { container } = renderApp(`/aprovar#${TOKEN}`);
    await screen.findByText('1 de 3 aprovados');

    const { violations } = await axe(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((v) => v.id)).toEqual([]);

    const approve = within(card(/10:00/)).getByRole('button', { name: 'Aprovar' });
    approve.focus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByText('Post aprovado. Obrigado!')).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/approval-links/decisions')).toBe(true);
  });

  it('[APR-03.9] layout de 375 px: uma coluna fluida, sem largura fixa, botões em largura total', async () => {
    setup();
    renderApp(`/aprovar#${TOKEN}`);
    await screen.findByText('1 de 3 aprovados');

    const main = screen.getByRole('main');
    expect(main).toHaveClass('px-4');
    const column = main.firstElementChild as HTMLElement;
    expect(column).toHaveClass('w-full', 'min-w-0');
    expect(column.className).not.toMatch(/\bw-\[\d+px\]|min-w-\[\d+px\]/);
    for (const heading of screen.getAllByRole('heading', { level: 3 })) {
      expect(heading.closest('article')).toHaveClass('min-w-0');
    }
    const actions = within(card(/10:00/)).getByRole('button', { name: 'Aprovar' });
    expect(actions).toHaveClass('w-full');
    expect(actions.parentElement).toHaveClass('flex-col');
  });
});
