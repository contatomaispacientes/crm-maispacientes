import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetSessionForTests, session } from '@/lib/auth';
import { apiError, json, mockApi } from '@/test/fetch-mock';
import { location, LOCATION_A, renderApp, user } from '@/test/render';

const SENHA = 'uma-senha-bem-comprida';
const CHALLENGE = 'desafio-'.padEnd(40, 'x');

async function entrar(actor: ReturnType<typeof userEvent.setup>) {
  await actor.type(screen.getByLabelText('E-mail'), 'Ana@Exemplo.com');
  await actor.type(screen.getByLabelText('Senha'), SENHA);
  await actor.click(screen.getByRole('button', { name: 'Entrar' }));
}

describe('login', () => {
  it('[FND-11.1] senha certa sem 2 etapas abre a sessão e volta à rota de destino', async () => {
    resetSessionForTests({ status: 'anonymous' });
    const { calls } = mockApi({
      'POST /auth/login': () => json({ accessToken: 't1', user: user('MEMBER') }),
      [`GET /locations/${LOCATION_A}`]: () => json(location(LOCATION_A, 'Clínica A')),
    });
    const actor = userEvent.setup();
    const { router } = renderApp(`/login?redirect=${encodeURIComponent(`/l/${LOCATION_A}/midia`)}`);

    await entrar(actor);

    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_A}/midia`));
    expect(calls.find((call) => call.path === '/auth/login')?.body).toEqual({
      email: 'ana@exemplo.com',
      password: SENHA,
    });
    expect(session.getAccessToken()).toBe('t1');
  });

  it('[FND-11.1] redirect para outro domínio é ignorado', async () => {
    resetSessionForTests({ status: 'anonymous' });
    mockApi({
      'POST /auth/login': () => json({ accessToken: 't1', user: user('MEMBER') }),
      'GET /locations': () => json({ items: [], page: 1, pageSize: 20, total: 0 }),
    });
    const actor = userEvent.setup();
    const { router } = renderApp('/login?redirect=https://malicioso.example/x');

    await entrar(actor);

    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it('[FND-11.1] senha e depois o código: o desafio não vai para a URL', async () => {
    resetSessionForTests({ status: 'anonymous' });
    const { calls } = mockApi({
      'POST /auth/login': () => json({ step: 'TOTP', challengeToken: CHALLENGE }),
      'POST /auth/login/totp': () => json({ accessToken: 't2', user: user('OWNER') }),
    });
    const actor = userEvent.setup();
    const { router } = renderApp('/login?redirect=%2Fconta');

    await entrar(actor);

    expect(await screen.findByRole('heading', { name: 'Código de verificação' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login/2fa');
    expect(router.state.location.search).toBe('?redirect=%2Fconta');
    expect(session.getState().status).toBe('anonymous');

    mockApi({
      'POST /auth/login/totp': () => json({ accessToken: 't2', user: user('OWNER') }),
      'GET /auth/me': () =>
        json({ user: user('OWNER'), agencyRole: 'OWNER', totpEnabled: true, totpRequired: true }),
    });
    // Os apps mostram o código com um espaço no meio.
    await actor.type(screen.getByLabelText('Código de 6 números'), '123 456');
    await actor.click(screen.getByRole('button', { name: 'Confirmar' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/conta'));
    expect(session.getAccessToken()).toBe('t2');
    expect(calls).toHaveLength(1);
  });

  it('[FND-11.1] /login/2fa sem o desafio volta para a senha, mantendo o destino', async () => {
    resetSessionForTests({ status: 'anonymous' });
    mockApi({});

    const { router } = renderApp('/login/2fa?redirect=%2Fconta');

    expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.search).toBe('?redirect=%2Fconta');
  });

  it('[FND-03.3] escopo de configuração força /configurar-2fa e guarda o destino', async () => {
    resetSessionForTests({ status: 'anonymous' });
    mockApi({
      'POST /auth/login': () => json({ step: 'TOTP_SETUP', accessToken: 'setup' }),
      'GET /auth/me': () =>
        json({ user: user('OWNER'), agencyRole: 'OWNER', totpEnabled: false, totpRequired: true }),
      'POST /auth/totp/setup': () =>
        json({
          secret: 'JBSWY3DPEHPK3PXP',
          otpauthUrl: 'otpauth://totp/x',
          qrDataUrl: 'data:image/png;base64,AA',
        }),
    });
    const actor = userEvent.setup();
    const { router } = renderApp('/login?redirect=%2Fagencia%2Fusuarios');

    await entrar(actor);

    expect(
      await screen.findByRole('heading', { name: 'Configurar verificação em duas etapas' }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/configurar-2fa');
    expect(router.state.location.search).toBe('?redirect=%2Fagencia%2Fusuarios');
    expect(session.getState().scope).toBe('totp_setup');

    await actor.click(screen.getByRole('button', { name: 'Sair' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });

  it.each([
    ['INVALID_CREDENTIALS', 401, undefined, 'E-mail ou senha inválidos.'],
    [
      'ACCOUNT_LOCKED',
      429,
      { retryAfterMinutes: 15 },
      'Muitas tentativas erradas. Tente de novo em 15 minutos.',
    ],
  ])('[FND-11.1] %s aparece em pt-BR na tela', async (code, status, details, message) => {
    resetSessionForTests({ status: 'anonymous' });
    const { calls } = mockApi({
      'POST /auth/login': () => apiError(status, code, 'Erro', details),
    });
    const actor = userEvent.setup();
    const { router } = renderApp('/login');

    await entrar(actor);

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(router.state.location.pathname).toBe('/login');
    // Um 401 do login não é sessão expirada: nada de renovar.
    expect(calls.map((call) => call.path)).toEqual(['/auth/login']);
  });

  it('[FND-11.1] TOTP_INVALID mantém a pessoa na tela do código', async () => {
    resetSessionForTests({ status: 'anonymous' });
    mockApi({
      'POST /auth/login': () => json({ step: 'TOTP', challengeToken: CHALLENGE }),
      'POST /auth/login/totp': () => apiError(401, 'TOTP_INVALID'),
    });
    const actor = userEvent.setup();
    const { router } = renderApp('/login');
    await entrar(actor);

    await actor.type(await screen.findByLabelText('Código de 6 números'), '000000');
    await actor.click(screen.getByRole('button', { name: 'Confirmar' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Código inválido ou já usado.');
    expect(router.state.location.pathname).toBe('/login/2fa');
  });

  it('[FND-11.1] desafio vencido volta para a senha com aviso', async () => {
    resetSessionForTests({ status: 'anonymous' });
    mockApi({
      'POST /auth/login': () => json({ step: 'TOTP', challengeToken: CHALLENGE }),
      'POST /auth/login/totp': () => apiError(401, 'UNAUTHORIZED'),
    });
    const actor = userEvent.setup();
    const { router } = renderApp('/login');
    await entrar(actor);

    await actor.type(await screen.findByLabelText('Código de 6 números'), '123456');
    await actor.click(screen.getByRole('button', { name: 'Confirmar' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(await screen.findByText(/O prazo para digitar o código acabou/)).toBeInTheDocument();
  });

  it('[FND-11.1] campos inválidos são barrados antes de chamar a API', async () => {
    resetSessionForTests({ status: 'anonymous' });
    const { calls } = mockApi({});
    const actor = userEvent.setup();
    renderApp('/login');

    await actor.click(screen.getByRole('button', { name: 'Entrar' }));

    expect(await screen.findByText('Informe um e-mail válido.')).toBeInTheDocument();
    expect(screen.getByText('Informe a senha.')).toBeInTheDocument();
    expect(screen.getByLabelText('E-mail')).toHaveAttribute('aria-invalid', 'true');
    expect(calls).toHaveLength(0);
  });
});
