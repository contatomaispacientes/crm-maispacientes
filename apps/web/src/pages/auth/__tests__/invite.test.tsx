import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetSessionForTests, session } from '@/lib/auth';
import { apiError, json, mockApi } from '@/test/fetch-mock';
import { renderApp, signIn } from '@/test/render';

const TOKEN = 'A'.repeat(43);
const convidada = { name: 'Bia Lima', email: 'bia.lima@exemplo.com' };

describe('aceite de convite', () => {
  it('[FND-05.2] mostra nome e e-mail, define a senha e leva ao login', async () => {
    resetSessionForTests({ status: 'anonymous' });
    const { calls } = mockApi({
      'POST /invites/inspect': () => json(convidada),
      'POST /invites/accept': () => new Response(null, { status: 204 }),
    });
    const actor = userEvent.setup();
    const { router } = renderApp(`/convite#token=${TOKEN}`);

    expect(await screen.findByText('Bia Lima')).toBeInTheDocument();
    expect(screen.getByText('bia.lima@exemplo.com')).toBeInTheDocument();
    await actor.type(screen.getByLabelText('Nova senha'), 'cavalo-correto-bateria');
    await actor.click(screen.getByRole('button', { name: 'Criar senha' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(await screen.findByText(/Senha criada/)).toBeInTheDocument();
    // O token só viaja no corpo: nunca em query string, do app ou da API.
    expect(router.state.location.search).toBe('');
    expect(router.state.location.hash).toBe('');
    for (const call of calls) {
      expect(call.method).toBe('POST');
      expect(call.query.toString()).toBe('');
      expect(call.path).not.toContain(TOKEN);
      expect((call.body as { token: string }).token).toBe(TOKEN);
    }
  });

  it('[FND-05.2] a política de senha é conferida antes de enviar, com a regra do shared', async () => {
    resetSessionForTests({ status: 'anonymous' });
    const { calls } = mockApi({ 'POST /invites/inspect': () => json(convidada) });
    const actor = userEvent.setup();
    renderApp(`/convite#token=${TOKEN}`);

    await actor.type(await screen.findByLabelText('Nova senha'), 'bia.lima');
    await actor.click(screen.getByRole('button', { name: 'Criar senha' }));

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent('Use pelo menos 12 caracteres');
    expect(alerta).toHaveTextContent('Não use o seu e-mail na senha');
    expect(calls.map((call) => call.path)).toEqual(['/invites/inspect']);
  });

  it('[FND-05.2] PASSWORD_POLICY da API mostra os motivos', async () => {
    resetSessionForTests({ status: 'anonymous' });
    mockApi({
      'POST /invites/inspect': () => json(convidada),
      'POST /invites/accept': () => apiError(400, 'PASSWORD_POLICY', 'Erro', { reasons: ['CONTAINS_EMAIL'] }),
    });
    const actor = userEvent.setup();
    renderApp(`/convite#token=${TOKEN}`);

    await actor.type(await screen.findByLabelText('Nova senha'), 'cavalo-correto-bateria');
    await actor.click(screen.getByRole('button', { name: 'Criar senha' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Não use o seu e-mail na senha');
  });

  it('[FND-05.2] INVITE_INVALID explica e não pede senha', async () => {
    resetSessionForTests({ status: 'anonymous' });
    mockApi({ 'POST /invites/inspect': () => apiError(400, 'INVITE_INVALID') });

    renderApp(`/convite#token=${TOKEN}`);

    expect(await screen.findByRole('heading', { name: 'Convite inválido' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Nova senha')).not.toBeInTheDocument();
  });

  it.each(['/convite', '/convite#token=curto', `/convite?token=${TOKEN}`])(
    '[FND-05.2] %s é convite inválido, sem chamar a API',
    async (path) => {
      resetSessionForTests({ status: 'anonymous' });
      const { calls } = mockApi({});

      renderApp(path);

      expect(await screen.findByRole('heading', { name: 'Convite inválido' })).toBeInTheDocument();
      expect(calls).toHaveLength(0);
    },
  );

  it('[FND-05.2] falha de servidor ao conferir o link permite tentar de novo', async () => {
    resetSessionForTests({ status: 'anonymous' });
    let falhar = true;
    mockApi({
      'POST /invites/inspect': () => (falhar ? apiError(500, 'INTERNAL_ERROR') : json(convidada)),
    });
    const actor = userEvent.setup();
    renderApp(`/convite#token=${TOKEN}`);

    const retry = await screen.findByRole('button', { name: 'Tentar de novo' });
    falhar = false;
    await actor.click(retry);

    expect(await screen.findByText('Bia Lima')).toBeInTheDocument();
  });

  it('[FND-05.2] com outra conta aberta no navegador, sai dela ao aceitar', async () => {
    signIn('OWNER');
    mockApi({
      'POST /invites/inspect': () => json(convidada),
      'POST /invites/accept': () => new Response(null, { status: 204 }),
      'POST /auth/logout': () => new Response(null, { status: 204 }),
    });
    const actor = userEvent.setup();
    const { router } = renderApp(`/convite#token=${TOKEN}`);

    await actor.type(await screen.findByLabelText('Nova senha'), 'cavalo-correto-bateria');
    await actor.click(screen.getByRole('button', { name: 'Criar senha' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(session.getState().status).toBe('anonymous');
  });
});
