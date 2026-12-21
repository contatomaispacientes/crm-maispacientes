import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { McpAuthRequestView } from '@crmsociais/shared';
import { resetSessionForTests } from '@/lib/auth';
import { apiError, json, mockApi } from '@/test/fetch-mock';
import { renderApp, signIn } from '@/test/render';

const goToExternal = vi.hoisted(() => vi.fn());
vi.mock('@/lib/external-navigation', () => ({ goToExternal }));

const ID = 'pedido-123';
const URL_CONSENT = `/mcp/autorizar?pedido=${ID}`;
const view: McpAuthRequestView = {
  id: ID,
  clientName: 'Claude',
  redirectHost: 'claude.ai',
  loopbackOnly: false,
  user: { name: 'Ana Souza', agencyRole: 'OWNER' },
  canAuthorize: true,
};
const RETURN_OK = 'https://claude.ai/api/mcp/auth_callback?code=abc&state=xyz';
const RETURN_DENIED = 'https://claude.ai/api/mcp/auth_callback?error=access_denied&state=xyz';

beforeEach(() => {
  goToExternal.mockReset();
  signIn('OWNER');
});

describe('tela de consentimento do Claude', () => {
  it('[MCP-01.3] mostra o cliente, o que pode e o que não pode; "Autorizar" segue para a URL da API', async () => {
    const { calls } = mockApi({
      [`GET /mcp/requests/${ID}`]: () => json(view),
      [`POST /mcp/requests/${ID}/approve`]: () => json({ redirectUrl: RETURN_OK }),
    });
    const actor = userEvent.setup();
    renderApp(URL_CONSENT);

    expect(
      await screen.findByText(/quer acessar o CRM Sociais da agência, em todas as sub-contas/),
    ).toBeInTheDocument();
    expect(screen.getByText('Claude', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'O Claude vai poder' })).toBeInTheDocument();
    expect(screen.getByText(/Criar, editar e apagar rascunhos e posts agendados/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'O Claude não vai poder' })).toBeInTheDocument();
    expect(screen.getByText('Publicar na hora')).toBeInTheDocument();
    expect(screen.getByText(/Aprovar posts/)).toBeInTheDocument();

    await actor.click(screen.getByRole('button', { name: 'Autorizar' }));
    await waitFor(() => expect(goToExternal).toHaveBeenCalledWith(RETURN_OK));
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/deny'))).toBe(false);
  });

  it('[MCP-01.3] "Cancelar" recusa e volta ao Claude com a URL de erro', async () => {
    const { calls } = mockApi({
      [`GET /mcp/requests/${ID}`]: () => json(view),
      [`POST /mcp/requests/${ID}/deny`]: () => json({ redirectUrl: RETURN_DENIED }),
    });
    const actor = userEvent.setup();
    renderApp(URL_CONSENT);

    await actor.click(await screen.findByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(goToExternal).toHaveBeenCalledWith(RETURN_DENIED));
    expect(calls.some((c) => c.path.endsWith('/approve'))).toBe(false);
  });

  it('[MCP-01.3] URL de retorno que não é http(s) não é seguida', async () => {
    mockApi({
      [`GET /mcp/requests/${ID}`]: () => json(view),
      [`POST /mcp/requests/${ID}/approve`]: () => json({ redirectUrl: 'javascript:alert(1)' }),
    });
    const actor = userEvent.setup();
    renderApp(URL_CONSENT);

    await actor.click(await screen.findByRole('button', { name: 'Autorizar' }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(goToExternal).not.toHaveBeenCalled();
  });

  it('[MCP-01.3] sem sessão vai ao login e guarda a mesma URL', async () => {
    resetSessionForTests({ status: 'anonymous' });
    mockApi({});
    const { router } = renderApp(URL_CONSENT);

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe(`?redirect=${encodeURIComponent(URL_CONSENT)}`);
  });

  it('[MCP-01.3] MEMBER vê o aviso e nenhum botão', async () => {
    signIn('MEMBER');
    mockApi({
      [`GET /mcp/requests/${ID}`]: () =>
        json({ ...view, user: { name: 'Caio', agencyRole: 'MEMBER' }, canAuthorize: false }),
    });
    renderApp(URL_CONSENT);

    expect(
      await screen.findByText(/Só o dono ou um administrador da agência pode conectar o Claude/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Autorizar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancelar' })).not.toBeInTheDocument();
  });

  it('[MCP-01.3] 403 MCP_OWNER_OR_ADMIN_REQUIRED ao autorizar troca a tela pelo aviso', async () => {
    mockApi({
      [`GET /mcp/requests/${ID}`]: () => json(view),
      [`POST /mcp/requests/${ID}/approve`]: () => apiError(403, 'MCP_OWNER_OR_ADMIN_REQUIRED'),
    });
    const actor = userEvent.setup();
    renderApp(URL_CONSENT);

    await actor.click(await screen.findByRole('button', { name: 'Autorizar' }));
    expect(
      await screen.findByText(/Só o dono ou um administrador da agência pode conectar o Claude/),
    ).toBeInTheDocument();
    expect(goToExternal).not.toHaveBeenCalled();
  });

  it('[MCP-01.3] pedido vencido pede para tentar de novo no Claude', async () => {
    mockApi({ [`GET /mcp/requests/${ID}`]: () => apiError(404, 'MCP_REQUEST_NOT_FOUND') });
    renderApp(URL_CONSENT);

    expect(await screen.findByRole('heading', { name: 'Pedido vencido' })).toBeInTheDocument();
    expect(screen.getByText(/Volte ao Claude e clique em "Conectar" de novo/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Autorizar' })).not.toBeInTheDocument();
  });
});
