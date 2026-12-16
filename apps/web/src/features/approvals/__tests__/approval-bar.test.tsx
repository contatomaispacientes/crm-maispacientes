import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'vitest-axe';
import type {
  AgencyRole,
  ApprovalEvent,
  ApprovalMode,
  ApprovalStatus,
  LocationRole,
  PostDetail,
  PostTargetView,
  SocialAccountDto,
} from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const base = `/locations/${LOCATION_A}`;
const POST_ID = '77777777-7777-4777-8777-777777777777';
const URL_POST = `/l/${LOCATION_A}/posts/${POST_ID}`;

const ig: SocialAccountDto = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  platform: 'INSTAGRAM',
  type: 'INSTAGRAM_BUSINESS',
  authProvider: 'META_INSTAGRAM',
  name: 'Dra. Alfa',
  username: 'dra.alfa',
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

const target = (over: Partial<PostTargetView> = {}): PostTargetView => ({
  id: 'aaaaaaaa-0000-4000-8000-000000000000',
  accountId: ig.id,
  platform: ig.platform,
  accountName: ig.name,
  format: 'PHOTO',
  captionOverride: null,
  options: {},
  status: 'SCHEDULED',
  runAt: '2026-12-20T12:00:00.000Z',
  holdReason: null,
  failureReason: null,
  failureMessage: null,
  attempts: 0,
  publishedAt: null,
  permalink: null,
  firstCommentOverride: null,
  comment: null,
  ...over,
});

const post = (
  approvalMode: ApprovalMode,
  approvalStatus: ApprovalStatus,
  over: Partial<PostDetail> = {},
): PostDetail => ({
  id: POST_ID,
  status: 'SCHEDULED',
  scheduledAt: '2026-12-20T12:00:00.000Z',
  plannedAt: '2026-12-20T12:00:00.000Z',
  thumbnailAssetId: null,
  thumbnail: null,
  mediaCount: 0,
  createdBy: { id: 'u1', name: 'Ana Souza' },
  updatedAt: '2026-12-10T12:00:00.000Z',
  seriesId: null,
  queueId: null,
  series: null,
  queue: null,
  version: 3,
  caption: 'Legenda salva',
  firstComment: null,
  mediaAssetIds: [],
  targets: [target()],
  approvalStatus,
  approvalMode,
  ...over,
});

type Handlers = Record<string, (req: MockRequest) => Response | Promise<Response>>;

function setup({
  agencyRole = 'MEMBER',
  role = 'MANAGER',
  detail,
  extra = {},
}: {
  agencyRole?: AgencyRole;
  role?: LocationRole;
  detail: () => PostDetail;
  extra?: Handlers;
}) {
  signIn(agencyRole);
  return mockApi({
    [`GET ${base}`]: () =>
      json({ ...location(LOCATION_A, 'Clínica Alfa', role), approvalMode: detail().approvalMode }),
    [`GET ${base}/social-accounts`]: () => json([ig]),
    [`GET ${base}/integration-status`]: () =>
      json({ counts: { ACTIVE: 1, NEEDS_REAUTH: 0, DISCONNECTED: 0 }, actionRequired: [] }),
    [`GET ${base}/posts/${POST_ID}`]: () => json(detail()),
    [`GET ${base}/assets`]: () => json({ items: [], page: 1, pageSize: 48, total: 0 }),
    [`GET ${base}/posts/conflicts`]: () => json([]),
    ...extra,
  });
}

const bar = () => screen.findByRole('region', { name: /Aprovação/ });
const actionCalls = (calls: MockRequest[]) =>
  calls.filter((c) => c.method === 'POST' && c.path === `${base}/posts/${POST_ID}/approval`);

beforeEach(() => signIn('MEMBER'));
afterEach(() => vi.unstubAllGlobals());

describe('faixa de aprovação no composer', () => {
  it('[APR-02.4] EDITOR no modo interno envia para aprovação; não vê Aprovar', async () => {
    let current = post('INTERNAL', 'NONE');
    const { calls } = setup({
      role: 'EDITOR',
      detail: () => current,
      extra: {
        [`POST ${base}/posts/${POST_ID}/approval`]: () => {
          current = post('INTERNAL', 'PENDING_INTERNAL');
          return json(current);
        },
      },
    });
    const user = userEvent.setup();
    renderApp(URL_POST);

    const region = await bar();
    expect(within(region).queryByRole('button', { name: 'Aprovar' })).not.toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: 'Pedir ajuste' })).not.toBeInTheDocument();
    await user.click(within(region).getByRole('button', { name: 'Enviar para aprovação' }));

    await waitFor(() => expect(actionCalls(calls)).toHaveLength(1));
    expect(actionCalls(calls)[0]?.body).toEqual({ action: 'SUBMIT', version: 3 });
    expect(await within(region).findByText('Aguardando aprovação')).toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: 'Enviar para aprovação' })).not.toBeInTheDocument();
  });

  it.each<[LocationRole, ApprovalStatus, string[], string[]]>([
    ['MANAGER', 'PENDING_INTERNAL', ['Aprovar', 'Pedir ajuste'], ['Enviar para aprovação']],
    ['EDITOR', 'PENDING_INTERNAL', [], ['Aprovar', 'Pedir ajuste', 'Enviar para aprovação']],
    ['VIEWER', 'PENDING_INTERNAL', [], ['Aprovar', 'Pedir ajuste', 'Enviar para aprovação']],
    ['EDITOR', 'CHANGES_REQUESTED', ['Enviar para aprovação'], ['Aprovar']],
    ['MANAGER', 'APPROVED', [], ['Aprovar', 'Pedir ajuste', 'Enviar para aprovação']],
  ])('[APR-02.4] %s com %s no modo interno: botões certos', async (role, status, shown, hidden) => {
    setup({ role, detail: () => post('INTERNAL', status) });
    renderApp(URL_POST);

    const region = await bar();
    for (const name of shown) expect(within(region).getByRole('button', { name })).toBeInTheDocument();
    for (const name of hidden) expect(within(region).queryByRole('button', { name })).not.toBeInTheDocument();
  });

  it('[APR-03.3] MANAGER no modo cliente envia o post ao cliente', async () => {
    const { calls } = setup({
      detail: () => post('CLIENT', 'NONE'),
      extra: {
        [`POST ${base}/posts/${POST_ID}/approval`]: () => json(post('CLIENT', 'PENDING_CLIENT')),
      },
    });
    const user = userEvent.setup();
    renderApp(URL_POST);

    const region = await bar();
    expect(within(region).queryByRole('button', { name: 'Enviar para aprovação' })).not.toBeInTheDocument();
    await user.click(within(region).getByRole('button', { name: 'Enviar ao cliente' }));

    await waitFor(() =>
      expect(actionCalls(calls)[0]?.body).toEqual({ action: 'SEND_TO_CLIENT', version: 3 }),
    );
    expect(await within(region).findByText('Aguardando cliente')).toBeInTheDocument();
  });

  it('[APR-02.2] "Pedir ajuste" exige comentário antes de enviar', async () => {
    const { calls } = setup({
      detail: () => post('INTERNAL', 'PENDING_INTERNAL'),
      extra: {
        [`POST ${base}/posts/${POST_ID}/approval`]: () => json(post('INTERNAL', 'CHANGES_REQUESTED')),
      },
    });
    const user = userEvent.setup();
    renderApp(URL_POST);

    const region = await bar();
    await user.click(within(region).getByRole('button', { name: 'Pedir ajuste' }));
    await user.click(within(region).getByRole('button', { name: 'Enviar pedido de ajuste' }));
    expect(await within(region).findByText('Escreva o que precisa mudar.')).toBeInTheDocument();
    expect(actionCalls(calls)).toHaveLength(0);

    await user.type(within(region).getByLabelText('O que precisa mudar?'), 'Trocar a foto');
    await user.click(within(region).getByRole('button', { name: 'Enviar pedido de ajuste' }));

    await waitFor(() =>
      expect(actionCalls(calls)[0]?.body).toEqual({
        action: 'REQUEST_CHANGES',
        comment: 'Trocar a foto',
        version: 3,
      }),
    );
    expect(await within(region).findByText('Ajuste pedido')).toBeInTheDocument();
  });

  it('[APR-02.4] histórico recolhível mostra quem, quando, ação, comentário e versão', async () => {
    const events: ApprovalEvent[] = [
      {
        id: 'e1',
        action: 'SUBMIT',
        fromStatus: 'NONE',
        toStatus: 'PENDING_INTERNAL',
        postVersion: 2,
        actor: { kind: 'USER', name: 'Bia Lima' },
        linkId: null,
        comment: null,
        createdAt: '2026-12-10T13:00:00.000Z',
      },
      {
        id: 'e2',
        action: 'CLIENT_REQUEST_CHANGES',
        fromStatus: 'PENDING_CLIENT',
        toStatus: 'CHANGES_REQUESTED',
        postVersion: 3,
        actor: { kind: 'CLIENT', name: 'Dr. Paulo' },
        linkId: 'l1',
        comment: 'Mudar o horário da consulta no texto',
        createdAt: '2026-12-11T14:30:00.000Z',
      },
    ];
    const { calls } = setup({
      detail: () => post('INTERNAL_AND_CLIENT', 'CHANGES_REQUESTED'),
      extra: { [`GET ${base}/posts/${POST_ID}/approval-events`]: () => json(events) },
    });
    const user = userEvent.setup();
    renderApp(URL_POST);

    const region = await bar();
    const toggle = within(region).getByRole('button', { name: 'Histórico de aprovação' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(calls.some((c) => c.path.endsWith('/approval-events'))).toBe(false);
    await user.click(toggle);

    const list = await within(region).findByRole('list', { name: 'Histórico de aprovação' });
    const items = within(list).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Enviar para aprovação');
    expect(items[0]).toHaveTextContent('Bia Lima · 10/12/2026 10:00 · versão 2');
    expect(items[1]).toHaveTextContent('Ajuste pedido pelo cliente');
    expect(items[1]).toHaveTextContent('Dr. Paulo');
    expect(items[1]).toHaveTextContent('Mudar o horário da consulta no texto');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
  });

  it('[APR-02.4] post mudado (POST_VERSION_CONFLICT) mostra a mensagem e recarrega o post', async () => {
    const { calls } = setup({
      detail: () => post('INTERNAL', 'PENDING_INTERNAL'),
      extra: {
        [`POST ${base}/posts/${POST_ID}/approval`]: () => apiError(409, 'POST_VERSION_CONFLICT'),
      },
    });
    const user = userEvent.setup();
    renderApp(URL_POST);

    const region = await bar();
    const before = calls.filter((c) => c.method === 'GET' && c.path === `${base}/posts/${POST_ID}`).length;
    await user.click(within(region).getByRole('button', { name: 'Aprovar' }));

    expect(await within(region).findByRole('alert')).toHaveTextContent(/salvou este post/);
    await waitFor(() =>
      expect(
        calls.filter((c) => c.method === 'GET' && c.path === `${base}/posts/${POST_ID}`).length,
      ).toBeGreaterThan(before),
    );
  });

  it('[APR-01.2] sem aprovação na sub-conta, a faixa não aparece', async () => {
    setup({ detail: () => post('NONE', 'NONE') });
    renderApp(URL_POST);

    await screen.findByRole('region', { name: 'Destinos do post' });
    expect(screen.queryByRole('region', { name: /^Aprovação/ })).not.toBeInTheDocument();
  });

  it('[APR-05.1] destino retido por aprovação mostra "Aguardando aprovação"', async () => {
    setup({
      detail: () =>
        post('INTERNAL', 'PENDING_INTERNAL', {
          status: 'ON_HOLD',
          targets: [target({ status: 'ON_HOLD', holdReason: 'APPROVAL_PENDING' })],
        }),
    });
    renderApp(URL_POST);

    const panel = await screen.findByRole('region', { name: 'Destinos do post' });
    expect(within(panel).getAllByText('Aguardando aprovação').length).toBeGreaterThan(0);
  });

  it('[APR-02.4] faixa de aprovação sem violações de acessibilidade', async () => {
    setup({ detail: () => post('INTERNAL', 'PENDING_INTERNAL') });
    const user = userEvent.setup();
    renderApp(URL_POST);

    const region = await bar();
    await user.click(within(region).getByRole('button', { name: 'Pedir ajuste' }));
    const { violations } = await axe(region, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((v) => v.id)).toEqual([]);
  });
});
