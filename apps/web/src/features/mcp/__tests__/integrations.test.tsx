import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AuditLogDto, McpAuthorizationDto, SocialAccountDto } from '@crmsociais/shared';
import { json, mockApi } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const conexao: McpAuthorizationDto = {
  id: 'auth-1',
  clientName: 'Claude',
  authorizedBy: { id: 'u1', name: 'Ana Souza' },
  createdAt: '2026-12-20T13:00:00.000Z',
  lastUsedAt: null,
};

function account(
  platform: SocialAccountDto['platform'],
  status: SocialAccountDto['status'],
): SocialAccountDto {
  return {
    id: `acc-${platform}-${status}`,
    platform,
    type: 'INSTAGRAM_BUSINESS',
    authProvider: 'META_FACEBOOK',
    name: `Conta ${platform}`,
    username: null,
    avatarUrl: null,
    status,
    statusReason: null,
    statusReasonLabel: null,
    connectedAt: '2026-12-01T12:00:00.000Z',
    connectedBy: { kind: 'user', name: 'Ana' },
    validity: { kind: 'auto' },
    needsAttention: false,
    canComment: true,
  };
}

beforeEach(() => signIn('OWNER'));

describe('Agência → Integrações', () => {
  it('[MCP-01.7] mostra o endereço do conector e as conexões; "Revogar" pede confirmação', async () => {
    let items = [conexao];
    const { calls } = mockApi({
      'GET /mcp-authorizations': () => json({ items }),
      'DELETE /mcp-authorizations/auth-1': () => {
        items = [];
        return new Response(null, { status: 204 });
      },
    });
    const actor = userEvent.setup();
    renderApp('/agencia/integracoes');

    expect(await screen.findByLabelText('Endereço do conector')).toHaveValue(
      `${window.location.origin}/api/mcp`,
    );
    await actor.click(screen.getByRole('button', { name: 'Copiar' }));
    expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/api/mcp`);
    expect(screen.getByText(/Adicionar conector personalizado/)).toBeInTheDocument();

    const table = await screen.findByRole('table', { name: 'Conexões do Claude' });
    expect(within(table).getByText('Ana Souza')).toBeInTheDocument();
    expect(within(table).getByText('20/12/2026, 10:00')).toBeInTheDocument();
    expect(within(table).getByText('Nunca')).toBeInTheDocument();

    await actor.click(within(table).getByRole('button', { name: /Revogar/ }));
    const dialog = await screen.findByRole('alertdialog');
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await actor.click(within(dialog).getByRole('button', { name: 'Revogar' }));

    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
    expect(await screen.findByText('Nenhuma conexão ainda')).toBeInTheDocument();
  });

  it('[MCP-01.7] "Cancelar" na confirmação não revoga', async () => {
    const { calls } = mockApi({ 'GET /mcp-authorizations': () => json({ items: [conexao] }) });
    const actor = userEvent.setup();
    renderApp('/agencia/integracoes');

    const table = await screen.findByRole('table', { name: 'Conexões do Claude' });
    await actor.click(within(table).getByRole('button', { name: /Revogar/ }));
    await actor.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancelar' }),
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });

  it('[MCP-01.7] MEMBER não abre Integrações', async () => {
    signIn('MEMBER');
    const { calls } = mockApi({});
    renderApp('/agencia/integracoes');
    await waitFor(() => expect(screen.queryByLabelText('Endereço do conector')).not.toBeInTheDocument());
    expect(calls.some((c) => c.path === '/mcp-authorizations')).toBe(false);
  });
});

describe('Configurações da sub-conta → Claude', () => {
  const base = `/locations/${LOCATION_A}`;

  it('[MCP-04.1] "Copiar instruções" leva nome, id, fuso, aprovação e só as redes conectadas', async () => {
    mockApi({
      [`GET ${base}`]: () => json({ ...location(LOCATION_A, 'Clínica Alfa'), approvalMode: 'CLIENT' }),
      [`GET ${base}/members`]: () => json([]),
      'GET /users': () => json({ items: [], page: 1, pageSize: 100, total: 0 }),
      [`GET ${base}/social-accounts`]: () =>
        json([
          account('INSTAGRAM', 'ACTIVE'),
          account('FACEBOOK', 'NEEDS_REAUTH'),
          account('TIKTOK', 'DISCONNECTED'),
        ]),
    });
    const actor = userEvent.setup();
    renderApp(`/l/${LOCATION_A}/configuracoes`);

    const section = (await screen.findByRole('heading', { name: 'Claude' })).closest('section')!;
    expect(within(section).getByRole('link', { name: /Agência → Integrações/ })).toHaveAttribute(
      'href',
      '/agencia/integracoes',
    );
    await actor.click(within(section).getByRole('button', { name: 'Copiar instruções' }));
    await within(section).findByRole('button', { name: 'Instruções copiadas' });

    const text = await navigator.clipboard.readText();
    expect(text).toContain('Sub-conta: Clínica Alfa');
    expect(text).toContain(`Id da sub-conta (subconta_id): ${LOCATION_A}`);
    expect(text).toContain('Fuso horário: America/Sao_Paulo');
    expect(text).toContain('exige aprovação');
    expect(text).toContain(`${window.location.origin}/api/mcp`);
    expect(text).toMatch(/Redes conectadas: Facebook, Instagram\./);
    expect(text).not.toContain('TikTok');
  });

  it('[MCP-04.1] MEMBER copia as instruções, mas não vê o link de Integrações', async () => {
    signIn('MEMBER');
    mockApi({
      [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa', 'MANAGER')),
      [`GET ${base}/members`]: () => json([]),
      [`GET ${base}/social-accounts`]: () => json([]),
    });
    const actor = userEvent.setup();
    renderApp(`/l/${LOCATION_A}/configuracoes`);

    const section = (await screen.findByRole('heading', { name: 'Claude' })).closest('section')!;
    expect(within(section).queryByRole('link')).not.toBeInTheDocument();
    await actor.click(within(section).getByRole('button', { name: 'Copiar instruções' }));
    await within(section).findByRole('button', { name: 'Instruções copiadas' });
    expect(await navigator.clipboard.readText()).toContain('Redes conectadas: nenhuma ainda');
  });
});

describe('auditoria', () => {
  it('[MCP-01.7] ação feita pelo conector aparece como "via Claude"', async () => {
    const entry = (id: string, data: unknown): AuditLogDto => ({
      id,
      action: 'post.created',
      entity: 'post',
      entityId: 'p',
      locationId: null,
      userId: 'u',
      userName: 'Ana Souza',
      data,
      createdAt: '2026-12-20T15:30:00.000Z',
    });
    mockApi({
      'GET /locations': () => json({ items: [], page: 1, pageSize: 100, total: 0 }),
      'GET /audit-logs': () =>
        json({ items: [entry('1', { via: 'mcp' }), entry('2', {})], page: 1, pageSize: 20, total: 2 }),
    });
    renderApp('/agencia/auditoria');

    const table = await screen.findByRole('table', { name: 'Registros de auditoria' });
    expect(within(table).getAllByText('via Claude')).toHaveLength(1);
  });
});
