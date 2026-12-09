import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import type { GrantCandidates, PublicConnectedAccount, PublicInvite } from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { renderApp } from '@/test/render';
import { OAUTH_RETURN_KEY } from '../oauth-return';
import { INVITE_TOKEN_KEY } from '../public-invite-api';

const goToExternal = vi.hoisted(() => vi.fn());
vi.mock('@/lib/external-navigation', () => ({ goToExternal }));

const TOKEN = `${'A'.repeat(22)}.${'B'.repeat(22)}.${'C'.repeat(43)}`;
const GRANT = '99999999-9999-4999-8999-999999999999';
const INVALID = 'Este link não é válido. Peça um novo link à agência.';

const invite: PublicInvite = {
  agencyName: 'Mais Pacientes',
  locationName: 'Clínica Alfa',
  platforms: ['INSTAGRAM', 'FACEBOOK', 'TIKTOK'],
  providers: ['META_FACEBOOK', 'META_INSTAGRAM'],
  capabilities: ['PUBLISH', 'READ_METRICS'],
  expiresAt: '2026-12-16T12:00:00.000Z',
};

const candidates = (): GrantCandidates => ({
  provider: 'META_FACEBOOK',
  expiresAt: new Date(Date.now() + 25 * 60_000).toISOString(),
  candidates: [
    {
      externalId: 'page-1',
      platform: 'FACEBOOK',
      type: 'FACEBOOK_PAGE',
      name: 'Página Alfa',
      username: null,
      pictureUrl: null,
      availability: 'AVAILABLE',
    },
    {
      externalId: 'ig-1',
      platform: 'INSTAGRAM',
      type: 'INSTAGRAM_BUSINESS',
      name: 'Dra. Alfa',
      username: 'dra.alfa',
      pictureUrl: null,
      availability: 'CONNECTED_HERE',
    },
    {
      externalId: 'page-2',
      platform: 'FACEBOOK',
      type: 'FACEBOOK_PAGE',
      name: 'Página Beta',
      username: null,
      pictureUrl: null,
      availability: 'CONNECTED_ELSEWHERE',
    },
  ],
});

type Handlers = Record<string, (req: MockRequest) => Response | Promise<Response>>;

function setup(extra: Handlers = {}) {
  return mockApi({
    'POST /connect-invites/inspect': () => json(invite),
    ...extra,
  });
}

/** O token nunca vai na URL de nenhuma requisição (só no corpo). */
function expectTokenOnlyInBodies(calls: MockRequest[]) {
  for (const call of calls) {
    expect(call.method).toBe('POST');
    expect(call.path).not.toContain(TOKEN);
    expect(call.query.toString()).toBe('');
    expect(call.token).toBeNull();
    expect((call.body as { token?: string }).token).toBe(TOKEN);
  }
}

beforeEach(() => {
  goToExternal.mockReset();
  sessionStorage.clear();
});

describe('página pública do convite', () => {
  it('[CON-10.1] [CON-10.3] mostra só agência, cliente, redes e capacidades, sem login', async () => {
    const { calls } = setup();
    renderApp(`/conectar#token=${TOKEN}`);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Conectar as redes de Clínica Alfa' }),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/Mais Pacientes/).length).toBeGreaterThan(0);
    expect(screen.getByText('Redes liberadas: Facebook, Instagram, TikTok.')).toBeInTheDocument();
    expect(screen.getByText('Publicar posts nas contas que você escolher')).toBeInTheDocument();
    expect(screen.getByText('Ler as métricas dos posts e das contas')).toBeInTheDocument();
    // Nenhuma navegação do app, nenhuma ação de desconectar.
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Desconectar/ })).not.toBeInTheDocument();
    expect(calls.map((c) => c.path)).toEqual(['/connect-invites/inspect']);
    expectTokenOnlyInBodies(calls);
  });

  it('[CON-10.1] o token sai do fragmento e fica só no sessionStorage da aba', async () => {
    setup();
    const { router } = renderApp(`/conectar#token=${TOKEN}`);

    await screen.findByRole('heading', { level: 1, name: /Clínica Alfa/ });
    await waitFor(() => expect(router.state.location.hash).toBe(''));
    expect(router.state.location.pathname).toBe('/conectar');
    expect(sessionStorage.getItem(INVITE_TOKEN_KEY)).toBe(TOKEN);
  });

  it('[CON-10.2] um botão por provedor configurado; rede sem provedor aparece "em breve"', async () => {
    setup();
    renderApp(`/conectar#token=${TOKEN}`);
    await screen.findByRole('heading', { level: 1, name: /Clínica Alfa/ });

    expect(screen.getByRole('button', { name: /Facebook e Instagram/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Instagram sem Página/ })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /TikTok/ })).not.toBeInTheDocument();
    const tiktok = screen.getByText('TikTok', { selector: 'span' }).closest('li') as HTMLElement;
    expect(within(tiktok).getByText('Em breve')).toBeInTheDocument();
  });

  it('[CON-10.2] entrar na rede guarda o retorno de convite e sai para o consentimento', async () => {
    const { calls } = setup({
      'POST /connect-invites/oauth/start': () =>
        json({ authorizeUrl: 'https://www.facebook.com/dialog/oauth?state=s' }),
    });
    renderApp(`/conectar#token=${TOKEN}`);

    await userEvent.click(await screen.findByRole('button', { name: /Facebook e Instagram/ }));

    await waitFor(() =>
      expect(goToExternal).toHaveBeenCalledWith('https://www.facebook.com/dialog/oauth?state=s'),
    );
    expect(calls.find((c) => c.path.endsWith('/oauth/start'))?.body).toEqual({
      token: TOKEN,
      provider: 'META_FACEBOOK',
    });
    expect(JSON.parse(sessionStorage.getItem(OAUTH_RETURN_KEY) ?? 'null')).toEqual({ kind: 'invite' });
    expectTokenOnlyInBodies(calls);
  });

  it.each([
    ['inexistente, vencido ou revogado', `#token=${TOKEN}`, true],
    ['token malformado', '#token=abc', false],
    ['sem token', '', false],
  ])('[CON-10.4] link %s mostra a mesma mensagem única', async (_, hash, callsApi) => {
    sessionStorage.setItem(INVITE_TOKEN_KEY, 'lixo');
    const { calls } = setup({
      'POST /connect-invites/inspect': () => apiError(400, 'INVITE_INVALID', 'Convite inválido'),
    });
    renderApp(`/conectar${hash}`);

    expect(await screen.findByRole('heading', { level: 1, name: 'Link inválido' })).toBeInTheDocument();
    expect(screen.getByText(INVALID)).toBeInTheDocument();
    expect(calls.length > 0).toBe(callsApi);
    await waitFor(() => expect(sessionStorage.getItem(INVITE_TOKEN_KEY)).toBeNull());
  });

  it('[CON-10.2] o retorno da rede pelo convite leva à seleção pública', async () => {
    sessionStorage.setItem(INVITE_TOKEN_KEY, TOKEN);
    sessionStorage.setItem(OAUTH_RETURN_KEY, JSON.stringify({ kind: 'invite' }));
    const { calls } = setup({
      [`POST /connect-invites/grants/${GRANT}/candidates`]: () => json(candidates()),
    });
    const { router } = renderApp(`/conexao/retorno?grant=${GRANT}`);

    expect(await screen.findByRole('heading', { level: 1, name: 'Escolha as contas' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`/conectar/selecionar/${GRANT}`);
    expect(sessionStorage.getItem(OAUTH_RETURN_KEY)).toBeNull();
    expectTokenOnlyInBodies(calls);
  });

  it('[CON-10.4] link novo colado na mesma aba troca o convite', async () => {
    const OTHER = `${'D'.repeat(22)}.${'E'.repeat(22)}.${'F'.repeat(43)}`;
    const { calls } = setup({
      'POST /connect-invites/inspect': (req) =>
        (req.body as { token: string }).token === TOKEN ? apiError(400, 'INVITE_INVALID') : json(invite),
    });
    const { router } = renderApp(`/conectar#token=${TOKEN}`);
    expect(await screen.findByText(INVALID)).toBeInTheDocument();

    await router.navigate(`/conectar#token=${OTHER}`);
    expect(await screen.findByRole('heading', { level: 1, name: /Clínica Alfa/ })).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.hash).toBe(''));
    expect(sessionStorage.getItem(INVITE_TOKEN_KEY)).toBe(OTHER);
    expect((calls.at(-1)?.body as { token: string }).token).toBe(OTHER);
  });

  it('[CON-10.2] sem o retorno guardado, o cliente com convite na aba volta à página do convite', async () => {
    sessionStorage.setItem(INVITE_TOKEN_KEY, TOKEN);
    setup({ [`POST /connect-invites/grants/${GRANT}/candidates`]: () => json(candidates()) });
    const { router } = renderApp(`/conexao/retorno?grant=${GRANT}`);

    expect(await screen.findByRole('heading', { level: 1, name: 'Escolha as contas' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`/conectar/selecionar/${GRANT}`);
  });

  it('[CON-10.2] erro no retorno da rede volta à página do convite com a mensagem', async () => {
    sessionStorage.setItem(INVITE_TOKEN_KEY, TOKEN);
    sessionStorage.setItem(OAUTH_RETURN_KEY, JSON.stringify({ kind: 'invite' }));
    setup();
    const { router } = renderApp('/conexao/retorno?erro=OAUTH_DENIED');

    await screen.findByRole('heading', { level: 1, name: /Clínica Alfa/ });
    expect(router.state.location.pathname).toBe('/conectar');
    expect(screen.getByRole('status')).toHaveTextContent(/cancel/i);
  });

  it('[CON-10.3] a seleção não mostra o nome de outra sub-conta e permite renovar a já conectada', async () => {
    sessionStorage.setItem(INVITE_TOKEN_KEY, TOKEN);
    setup({ [`POST /connect-invites/grants/${GRANT}/candidates`]: () => json(candidates()) });
    renderApp(`/conectar/selecionar/${GRANT}`);

    const beta = await screen.findByRole('checkbox', { name: /Página Beta/ });
    expect(beta).toBeDisabled();
    expect(screen.getByText('Já conectada em outro cliente da agência')).toBeInTheDocument();
    expect(screen.queryByText(/sub-conta/)).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Dra. Alfa/ })).toBeEnabled();
    expect(screen.getByRole('timer')).toBeInTheDocument();
  });

  it('[CON-10.6] confirmar leva à confirmação com as contas conectadas', async () => {
    sessionStorage.setItem(INVITE_TOKEN_KEY, TOKEN);
    const connected: PublicConnectedAccount[] = [
      { platform: 'FACEBOOK', type: 'FACEBOOK_PAGE', name: 'Página Alfa' },
      { platform: 'INSTAGRAM', type: 'INSTAGRAM_BUSINESS', name: 'Dra. Alfa' },
    ];
    const { calls } = setup({
      [`POST /connect-invites/grants/${GRANT}/candidates`]: () => json(candidates()),
      [`POST /connect-invites/grants/${GRANT}/confirm`]: () => json(connected, 201),
    });
    const { router } = renderApp(`/conectar/selecionar/${GRANT}`);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('checkbox', { name: /Página Alfa/ }));
    await user.click(screen.getByRole('checkbox', { name: /Dra. Alfa/ }));
    await user.click(screen.getByRole('button', { name: 'Conectar 2 contas' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Pronto, contas conectadas' }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/conectar/concluido');
    const list = screen.getByRole('list', { name: 'Contas conectadas' });
    expect(within(list).getByText('Página Alfa')).toBeInTheDocument();
    expect(within(list).getByText('Instagram · Conta comercial')).toBeInTheDocument();
    expect(calls.find((c) => c.path.endsWith('/confirm'))?.body).toEqual({
      token: TOKEN,
      externalIds: ['page-1', 'ig-1'],
    });
    expectTokenOnlyInBodies(calls);
    expect(screen.queryByRole('button', { name: /Desconectar/ })).not.toBeInTheDocument();
  });

  it('[CON-10.6] a confirmação sem contas volta à página do convite', async () => {
    sessionStorage.setItem(INVITE_TOKEN_KEY, TOKEN);
    setup();
    const { router } = renderApp('/conectar/concluido');
    await screen.findByRole('heading', { level: 1, name: /Clínica Alfa/ });
    expect(router.state.location.pathname).toBe('/conectar');
  });

  it('[CON-10.4] convite revogado no meio da seleção mostra o link inválido', async () => {
    sessionStorage.setItem(INVITE_TOKEN_KEY, TOKEN);
    setup({
      [`POST /connect-invites/grants/${GRANT}/candidates`]: () => json(candidates()),
      [`POST /connect-invites/grants/${GRANT}/confirm`]: () => apiError(400, 'INVITE_INVALID'),
    });
    renderApp(`/conectar/selecionar/${GRANT}`);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('checkbox', { name: /Página Alfa/ }));
    await user.click(screen.getByRole('button', { name: 'Conectar 1 conta' }));
    expect(await screen.findByText(INVALID)).toBeInTheDocument();
  });

  it('[CON-10.2] conta tomada por outro cliente no meio é desmarcada e explicada sem nome de sub-conta', async () => {
    sessionStorage.setItem(INVITE_TOKEN_KEY, TOKEN);
    setup({
      [`POST /connect-invites/grants/${GRANT}/candidates`]: () => json(candidates()),
      [`POST /connect-invites/grants/${GRANT}/confirm`]: () =>
        apiError(409, 'ACCOUNT_ALREADY_CONNECTED', 'x', { accounts: [{ externalId: 'page-1' }] }),
    });
    renderApp(`/conectar/selecionar/${GRANT}`);
    const user = userEvent.setup();

    const alfa = await screen.findByRole('checkbox', { name: /Página Alfa/ });
    await user.click(alfa);
    await user.click(screen.getByRole('button', { name: 'Conectar 1 conta' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Página Alfa já está conectada em outro cliente da agência.',
    );
    expect(alfa).not.toBeChecked();
  });

  it('[CON-10.2] autorização vencida volta à página do convite com o aviso', async () => {
    sessionStorage.setItem(INVITE_TOKEN_KEY, TOKEN);
    setup({
      [`POST /connect-invites/grants/${GRANT}/candidates`]: () => apiError(410, 'OAUTH_GRANT_EXPIRED'),
    });
    const { router } = renderApp(`/conectar/selecionar/${GRANT}`);

    await waitFor(() => expect(router.state.location.pathname).toBe('/conectar'));
    expect(await screen.findByRole('alert')).toHaveTextContent('A autorização venceu. Conecte de novo.');
  });

  it('[CON-NF7] a página pública não tem violações de acessibilidade e funciona pelo teclado', async () => {
    setup({
      'POST /connect-invites/oauth/start': () => json({ authorizeUrl: 'https://www.instagram.com/oauth' }),
    });
    const { container } = renderApp(`/conectar#token=${TOKEN}`);
    await screen.findByRole('heading', { level: 1, name: /Clínica Alfa/ });

    const { violations } = await axe(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((v) => v.id)).toEqual([]);

    const user = userEvent.setup();
    await user.tab();
    expect(screen.getByRole('button', { name: /Facebook e Instagram/ })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: /Instagram sem Página/ })).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(goToExternal).toHaveBeenCalledWith('https://www.instagram.com/oauth'));
  });

  it('[CON-NF7] a seleção pública não tem violações de acessibilidade', async () => {
    sessionStorage.setItem(INVITE_TOKEN_KEY, TOKEN);
    setup({ [`POST /connect-invites/grants/${GRANT}/candidates`]: () => json(candidates()) });
    const { container } = renderApp(`/conectar/selecionar/${GRANT}`);
    await screen.findByRole('checkbox', { name: /Página Alfa/ });

    const { violations } = await axe(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((v) => v.id)).toEqual([]);
  });
});
