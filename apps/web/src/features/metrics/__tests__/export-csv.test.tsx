import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  KPIS,
  type Kpi,
  type KpiValue,
  type LocationDto,
  type MetricsOverviewResponse,
  type MetricsPostsResponse,
  type Paginated,
  type SocialAccountDto,
} from '@crmsociais/shared';
import { apiError, json, mockApi, type MockRequest } from '@/test/fetch-mock';
import { LOCATION_A, location, renderApp, signIn } from '@/test/render';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const base = `/locations/${LOCATION_A}`;
const PAGE = `/l/${LOCATION_A}/estatisticas`;
const ACCOUNT_IG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CSV = '﻿Data e hora;Rede\r\n14/12/2026 09:00;Instagram\r\n';

const igAccount: SocialAccountDto = {
  id: ACCOUNT_IG,
  platform: 'INSTAGRAM',
  type: 'INSTAGRAM_BUSINESS',
  authProvider: 'META_FACEBOOK',
  name: 'Dra. Alfa',
  username: null,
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

const empty: KpiValue = { value: null, previous: null, deltaPct: null };
const overview: MetricsOverviewResponse = {
  range: { from: '2026-11-15', to: '2026-12-14', previousFrom: '2026-10-16', previousTo: '2026-11-14' },
  kpis: Object.fromEntries(KPIS.map((key) => [key, empty])) as Record<Kpi, KpiValue>,
  freshness: { oldestSuccessAt: null, accounts: [] },
};
const posts: MetricsPostsResponse = {
  items: [],
  total: 0,
  totals: {
    posts: 0,
    views: null,
    reach: null,
    likes: null,
    comments: null,
    shares: null,
    saves: null,
    engagement: null,
    engagementRate: null,
  },
};

function setup(csvHandler: (req: MockRequest) => Response) {
  const loc = location(LOCATION_A, 'Clínica Alfa', 'VIEWER');
  return mockApi({
    [`GET ${base}`]: () => json(loc),
    'GET /locations': () =>
      json({ items: [loc], page: 1, pageSize: 50, total: 1 } satisfies Paginated<LocationDto>),
    [`GET ${base}/social-accounts`]: () => json([igAccount]),
    [`GET ${base}/integration-status`]: () =>
      json({ counts: { ACTIVE: 1, NEEDS_REAUTH: 0, DISCONNECTED: 0 }, actionRequired: [] }),
    [`GET ${base}/metrics/overview`]: () => json(overview),
    [`GET ${base}/metrics/daily`]: () => json({ days: [] }),
    [`GET ${base}/metrics/posts`]: () => json(posts),
    [`GET ${base}/metrics/posts.csv`]: csvHandler,
    [`GET ${base}/metrics/breakdown`]: (req) =>
      json({ dimension: req.query.get('dimension'), groups: [], total: posts.totals, overlapping: false }),
    [`GET ${base}/categories`]: () => json({ items: [] }),
    [`GET ${base}/tags`]: () => json({ items: [] }),
  });
}

const csvResponse = () =>
  new Response(CSV, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="estatisticas-clinica-alfa-2026-12-01-2026-12-07.csv"',
    },
  });

let created: Blob[];
let click: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
  signIn('MEMBER');
  toast.error.mockReset();
  created = [];
  // O jsdom não tem `createObjectURL`.
  Object.assign(URL, {
    createObjectURL: (blob: Blob) => {
      created.push(blob);
      return 'blob:csv';
    },
    revokeObjectURL: () => {},
  });
  click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  click.mockRestore();
});

describe('Estatísticas: exportar CSV', () => {
  it('[REL-02.1][REL-05.1] VIEWER baixa o CSV com o token, o período, os filtros e a ordenação da tela', async () => {
    const user = userEvent.setup();
    const { calls } = setup(csvResponse);
    renderApp(`${PAGE}?de=2026-12-01&ate=2026-12-07&contas=${ACCOUNT_IG}&redes=INSTAGRAM&ordem=reach`);

    await user.click(await screen.findByRole('button', { name: 'Exportar CSV' }));

    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    const request = calls.find((call) => call.path === `${base}/metrics/posts.csv`)!;
    expect(request.token).toBe('token-1');
    expect(Object.fromEntries(request.query)).toMatchObject({
      from: '2026-12-01',
      to: '2026-12-07',
      accountIds: ACCOUNT_IG,
      platforms: 'INSTAGRAM',
      sort: 'reach',
    });
    expect(request.query.has('page')).toBe(false);
    expect(request.query.has('pageSize')).toBe(false);
    const anchor = click.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toBe('estatisticas-clinica-alfa-2026-12-01-2026-12-07.csv');
    // O BOM chega intacto (o decodificador padrão o tiraria).
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await created[0]!.arrayBuffer());
    expect(text).toBe(CSV);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('[REL-02.4] recorte grande demais: toast pedindo um período menor, sem download', async () => {
    const user = userEvent.setup();
    setup(() => apiError(422, 'EXPORT_TOO_LARGE', 'Recorte grande demais'));
    renderApp(`${PAGE}?de=2026-12-01&ate=2026-12-07`);

    await user.click(await screen.findByRole('button', { name: 'Exportar CSV' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(toast.error.mock.calls[0]![0]).toMatch(/período menor/);
    expect(click).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Exportar CSV' })).toBeEnabled();
  });

  it('[REL-05.3] limite de exportações: toast com a mensagem de espera', async () => {
    const user = userEvent.setup();
    setup(() => apiError(429, 'RATE_LIMITED', 'Muitas requisições'));
    renderApp(`${PAGE}?de=2026-12-01&ate=2026-12-07`);

    await user.click(await screen.findByRole('button', { name: 'Exportar CSV' }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Muitas tentativas seguidas. Aguarde um instante.'),
    );
    expect(click).not.toHaveBeenCalled();
  });
});
