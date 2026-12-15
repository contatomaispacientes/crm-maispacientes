import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AgencyRole } from '@crmsociais/shared';
import { resetSessionForTests, session } from '@/lib/auth';
import { apiError, json, mockApi } from '@/test/fetch-mock';
import { renderApp, signIn, user } from '@/test/render';

const setup = {
  secret: 'JBSWY3DPEHPK3PXP',
  otpauthUrl: 'otpauth://totp/x',
  qrDataUrl: 'data:image/png;base64,AA',
};

const me = (agencyRole: AgencyRole, totpEnabled: boolean) => () =>
  json({
    user: user(agencyRole),
    agencyRole,
    totpEnabled,
    totpRequired: agencyRole !== 'MEMBER',
  });

describe('configurar a verificação em duas etapas', () => {
  it('[FND-03.1] mostra QR code e chave, confirma o código e abre a sessão completa', async () => {
    resetSessionForTests({
      status: 'authenticated',
      scope: 'totp_setup',
      token: 'setup',
      user: user('OWNER'),
    });
    const { calls } = mockApi({
      'POST /auth/totp/setup': () => json(setup),
      'POST /auth/totp/confirm': () => json({ accessToken: 'full', user: user('OWNER') }),
      'GET /auth/me': me('OWNER', true),
    });
    const actor = userEvent.setup();
    const { router } = renderApp('/configurar-2fa?redirect=%2Fconta');

    expect(await screen.findByRole('img', { name: /QR code/ })).toHaveAttribute('src', setup.qrDataUrl);
    expect(screen.getByText('JBSW Y3DP EHPK 3PXP')).toBeInTheDocument();
    await actor.type(screen.getByLabelText('Código de 6 números'), '123456');
    await actor.click(screen.getByRole('button', { name: 'Ativar' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/conta'));
    expect(session.getState().scope).toBe('full');
    expect(session.getAccessToken()).toBe('full');
    expect(calls.filter((call) => call.path === '/auth/totp/setup')).toHaveLength(1);
  });

  it('[FND-03.1] TOTP_INVALID não renova a sessão nem reenvia o código', async () => {
    resetSessionForTests({
      status: 'authenticated',
      scope: 'totp_setup',
      token: 'setup',
      user: user('OWNER'),
    });
    const { calls } = mockApi({
      'POST /auth/totp/setup': () => json(setup),
      'POST /auth/totp/confirm': () => apiError(401, 'TOTP_INVALID'),
    });
    const actor = userEvent.setup();
    const { router } = renderApp('/configurar-2fa');

    await actor.type(await screen.findByLabelText('Código de 6 números'), '000000');
    await actor.click(screen.getByRole('button', { name: 'Ativar' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Código inválido ou já usado.');
    expect(router.state.location.pathname).toBe('/configurar-2fa');
    expect(session.getState().status).toBe('authenticated');
    // Reenviar contaria duas falhas no bloqueio (FND-02.5).
    expect(calls.map((call) => call.path)).toEqual(['/auth/totp/setup', '/auth/totp/confirm']);
  });

  it('[FND-03.1] com as 2 etapas já ativas, avisa em vez de gerar outro QR code', async () => {
    signIn('MEMBER');
    mockApi({ 'POST /auth/totp/setup': () => apiError(409, 'TOTP_ALREADY_ENABLED') });

    renderApp('/configurar-2fa');

    expect(await screen.findByText(/já está ativa/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ir para a minha conta' })).toHaveAttribute('href', '/conta');
  });
});

describe('minha conta', () => {
  it('[FND-03.1] mostra os dados e leva à ativação quem está sem as 2 etapas', async () => {
    signIn('MEMBER');
    mockApi({ 'GET /auth/me': me('MEMBER', false) });

    renderApp('/conta');

    expect(await screen.findByRole('link', { name: 'Ativar' })).toHaveAttribute(
      'href',
      '/configurar-2fa?redirect=%2Fconta',
    );
    expect(screen.getByRole('main')).toHaveTextContent('ana@exemplo.com');
  });

  it('[FND-03.1] MEMBER desativa informando um código válido', async () => {
    signIn('MEMBER');
    let ativa = true;
    const { calls } = mockApi({
      'GET /auth/me': () => me('MEMBER', ativa)(),
      'POST /auth/totp/disable': () => {
        ativa = false;
        return new Response(null, { status: 204 });
      },
    });
    const actor = userEvent.setup();
    renderApp('/conta');

    await actor.type(await screen.findByLabelText('Código de 6 números'), '123456');
    await actor.click(screen.getByRole('button', { name: 'Desativar' }));

    expect(await screen.findByRole('link', { name: 'Ativar' })).toBeInTheDocument();
    expect(calls.find((call) => call.path === '/auth/totp/disable')?.body).toEqual({ code: '123456' });
  });

  it('[FND-03.1] código errado ao desativar mostra TOTP_INVALID e mantém a sessão', async () => {
    signIn('MEMBER');
    const { calls } = mockApi({
      'GET /auth/me': me('MEMBER', true),
      'POST /auth/totp/disable': () => apiError(401, 'TOTP_INVALID'),
      // O bloco de e-mails (spec 09) também está em /conta: sem ele, o erro dele seria outro alerta.
      'GET /me/notification-preferences': () => json({ emailDisabled: [] }),
    });
    const actor = userEvent.setup();
    renderApp('/conta');

    await actor.type(await screen.findByLabelText('Código de 6 números'), '000000');
    await actor.click(screen.getByRole('button', { name: 'Desativar' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Código inválido ou já usado.');
    expect(session.getState().status).toBe('authenticated');
    expect(calls.filter((call) => call.path === '/auth/totp/disable')).toHaveLength(1);
  });

  it('[FND-03.3] OWNER vê que a verificação é obrigatória e não há como desativar', async () => {
    signIn('OWNER');
    mockApi({ 'GET /auth/me': me('OWNER', true) });

    renderApp('/conta');

    expect(await screen.findByText(/obrigatória para o seu papel/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Desativar' })).not.toBeInTheDocument();
  });

  it('[FND-11.1] sair encerra a sessão e leva ao login', async () => {
    signIn('MEMBER');
    mockApi({
      'GET /auth/me': me('MEMBER', false),
      'POST /auth/logout': () => new Response(null, { status: 204 }),
    });
    const actor = userEvent.setup();
    const { router } = renderApp('/conta');

    await actor.click(await screen.findByRole('button', { name: 'Sair desta conta' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('');
    expect(session.getState().status).toBe('anonymous');
  });
});
