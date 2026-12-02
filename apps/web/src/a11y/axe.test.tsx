import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import type { AssetDto, AuditLogDto, LocationDto, MemberDto, Paginated, UserDto } from '@crmsociais/shared';
import { resetSessionForTests } from '@/lib/auth';
import { json, mockApi } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn, user } from '@/test/render';

/**
 * FND-11.8 e FND-NF6: `axe` em todas as telas da fundação. O jsdom não calcula cor nem layout,
 * então a regra de contraste fica de fora daqui e é coberta por `contrast.test.ts` (tokens do
 * tema). Violações "minor" também falham: não há tolerância para a fundação.
 */
const AXE_OPTIONS = { rules: { 'color-contrast': { enabled: false } } };

async function expectAccessible(container: HTMLElement) {
  const { violations } = await axe(container, AXE_OPTIONS);
  expect(
    violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.html.slice(0, 120)) })),
  ).toEqual([]);
}

const page = <T,>(items: T[], pageSize = 20): Paginated<T> => ({
  items,
  page: 1,
  pageSize,
  total: items.length,
});

const alfa: LocationDto = {
  id: LOCATION_A,
  name: 'Clínica Alfa',
  timezone: 'America/Sao_Paulo',
  status: 'ACTIVE',
  createdAt: '2026-11-30T12:00:00.000Z',
};
const bia: UserDto = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  name: 'Bia Lima',
  email: 'bia@exemplo.com',
  agencyRole: 'MEMBER',
  status: 'ACTIVE',
  totpEnabled: true,
  lastLoginAt: '2026-11-30T15:00:00.000Z',
  createdAt: '2026-11-01T12:00:00.000Z',
};
const membro: MemberDto = {
  userId: bia.id,
  name: bia.name,
  email: bia.email,
  status: 'ACTIVE',
  role: 'EDITOR',
};
const foto: AssetDto = {
  id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  kind: 'IMAGE',
  fileName: 'consultorio.png',
  mime: 'image/png',
  sizeBytes: 204800,
  width: 800,
  height: 600,
  durationMs: null,
  status: 'READY',
  publicUrl: 'http://media.test/locations/a/assets/1',
  createdBy: 'u',
  createdAt: '2026-11-30T12:00:00.000Z',
};
const registro: AuditLogDto = {
  id: '1',
  action: 'user.invited',
  entity: 'user',
  entityId: 'x',
  locationId: null,
  userId: 'u',
  userName: 'Ana Souza',
  data: {},
  createdAt: '2026-11-30T15:30:00.000Z',
};

const base = `/locations/${LOCATION_A}`;
const api = () =>
  mockApi({
    'GET /locations': () => json(page([alfa])),
    [`GET ${base}`]: () => json(location(LOCATION_A, 'Clínica Alfa')),
    'GET /users': () => json(page([bia])),
    'GET /audit-logs': () => json(page([registro])),
    [`GET ${base}/members`]: () => json([membro]),
    [`GET ${base}/assets`]: () => json(page([foto], 24)),
    'POST /invites/inspect': () => json({ name: 'Bia Lima', email: 'bia.lima@exemplo.com' }),
    'POST /auth/totp/setup': () =>
      json({
        secret: 'JBSWY3DPEHPK3PXP',
        otpauthUrl: 'otpauth://totp/x',
        qrDataUrl: 'data:image/png;base64,AA',
      }),
    'GET /auth/me': () =>
      json({ user: user('OWNER'), agencyRole: 'OWNER', totpEnabled: true, totpRequired: true }),
  });

describe('acessibilidade das telas (axe)', () => {
  it('[FND-11.8] sanidade: o axe acusa um campo sem rótulo', async () => {
    const host = document.createElement('div');
    host.innerHTML = '<main><input type="text" /></main>';
    document.body.append(host);
    const { violations } = await axe(host, AXE_OPTIONS);
    expect(violations.map((v) => v.id)).toContain('label');
    host.remove();
  });

  describe('sem sessão', () => {
    beforeEach(() => {
      resetSessionForTests({ status: 'anonymous' });
      api();
    });

    it('[FND-11.8] login', async () => {
      const { container } = renderApp('/login');
      await screen.findByRole('button', { name: 'Entrar' });
      await expectAccessible(container);
    });

    it('[FND-11.8] código de verificação (2 etapas)', async () => {
      const { container } = renderApp({ pathname: '/login/2fa', state: { challengeToken: 'x'.repeat(40) } });
      await screen.findByRole('heading', { name: 'Código de verificação' });
      await expectAccessible(container);
    });

    it('[FND-11.8] aceite de convite', async () => {
      const { container } = renderApp(`/convite#token=${'A'.repeat(43)}`);
      await screen.findByText('bia.lima@exemplo.com');
      await expectAccessible(container);
    });

    it('[FND-11.8] convite inválido', async () => {
      mockApi({
        'POST /invites/inspect': () => json({ error: { code: 'INVITE_INVALID', message: 'x' } }, 400),
      });
      const { container } = renderApp(`/convite#token=${'A'.repeat(43)}`);
      await screen.findByRole('heading');
      await expectAccessible(container);
    });
  });

  describe('autenticado', () => {
    beforeEach(() => {
      signIn('OWNER');
      api();
    });

    it('[FND-11.8] configurar 2 etapas', async () => {
      resetSessionForTests({
        status: 'authenticated',
        scope: 'totp_setup',
        token: 'setup',
        user: user('OWNER'),
      });
      const { container } = renderApp('/configurar-2fa');
      await screen.findByRole('img', { name: /QR code/ });
      await expectAccessible(container);
    });

    it('[FND-11.8] conta', async () => {
      const { container } = renderApp('/conta');
      await screen.findByRole('heading', { name: /conta/i });
      await expectAccessible(container);
    });

    it('[FND-11.8] sub-contas da agência', async () => {
      const { container } = renderApp('/agencia/sub-contas');
      await screen.findByRole('table', { name: 'Sub-contas da agência' });
      await expectAccessible(container);
    });

    it('[FND-11.8] usuários da agência', async () => {
      const { container } = renderApp('/agencia/usuarios');
      await screen.findByRole('table', { name: 'Usuários da agência' });
      await expectAccessible(container);
    });

    it('[FND-11.8] auditoria', async () => {
      const { container } = renderApp('/agencia/auditoria');
      await screen.findByRole('table', { name: 'Registros de auditoria' });
      await expectAccessible(container);
    });

    it('[FND-11.8] biblioteca de mídia', async () => {
      const { container } = renderApp(`/l/${LOCATION_A}/midia`);
      await screen.findByText('consultorio.png');
      await expectAccessible(container);
    });

    it('[FND-11.8] configurações da sub-conta', async () => {
      const { container } = renderApp(`/l/${LOCATION_A}/configuracoes`);
      await screen.findAllByText('Bia Lima');
      await expectAccessible(container);
    });

    it('[FND-11.8] estado de erro', async () => {
      mockApi({
        'GET /locations': () => json(page([])),
        'GET /audit-logs': () => json({ error: { code: 'INTERNAL_ERROR', message: 'x' } }, 500),
      });
      const { container } = renderApp('/agencia/auditoria');
      await screen.findByRole('button', { name: 'Tentar de novo' });
      await expectAccessible(container);
    });

    it('[FND-11.8] página não encontrada', async () => {
      const { container } = renderApp('/nao-existe');
      await screen.findByRole('heading', { level: 1 });
      await expectAccessible(container);
    });

    it('[FND-11.8] diálogo "Nova sub-conta" aberto', async () => {
      const actor = userEvent.setup();
      renderApp('/agencia/sub-contas');
      await actor.click(await screen.findByRole('button', { name: 'Nova sub-conta' }));
      const dialog = await screen.findByRole('dialog');
      await waitFor(() => expect(within(dialog).getByLabelText('Nome')).toBeInTheDocument());
      await expectAccessible(document.body);
    });
  });
});
