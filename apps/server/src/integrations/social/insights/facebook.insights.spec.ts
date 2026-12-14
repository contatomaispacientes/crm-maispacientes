/** Contrato das métricas da Página do Facebook contra respostas em `test/fixtures/social/facebook/insights-*`. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appSecretProof } from '../http';
import { ProviderAuthError, ProviderTemporaryError } from '../social-provider';
import { FacebookInsights } from './facebook.insights';
import {
  InsightsPermissionError,
  InsightsTargetGoneError,
  lastCompleteMetaDays,
  type PublishCredentials,
} from './social-insights';

const SECRET = 'segredo-do-app';
const TOKEN = 'token-da-pagina';
const PAGE = '104000000000001';
const POST_ID = '104000000000001_200000000000001';

const FIXTURES = join(__dirname, '../../../../test/fixtures/social/facebook');
const fixture = (name: string) => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
const errors = fixture('insights-errors');
const page = fixture('insights-page');

type Reply = { status?: number; body: unknown };

/** Responde as chamadas na ordem e guarda o que foi pedido. */
const graph = (...replies: Reply[]) => {
  const calls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      expect(init?.method ?? 'GET').toBe('GET');
      calls.push(new URL(input));
      const reply = replies[calls.length - 1];
      if (!reply) throw new Error('chamada a mais');
      return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
    }),
  );
  return calls;
};

const ok = (body: unknown): Reply => ({ body });
const fail = (name: string, httpStatus = 400): Reply => ({ status: httpStatus, body: errors[name] });
const path = (url: URL) => url.pathname.replace(/^\/v\d+\.\d+\//, '');

const insights = new FacebookInsights({ appId: '111', appSecret: SECRET, configId: '' });
const credentials: PublishCredentials = { accountId: 'acc-1', externalId: PAGE, accessToken: TOKEN };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('FacebookInsights.postMetrics', () => {
  it('[MET-01.2] insights do post, reações, comentários e compartilhamentos numa chamada; saves nulo', async () => {
    const calls = graph(ok(fixture('insights-post')));

    const values = await insights.postMetrics(credentials, POST_ID, 'PHOTO');

    expect(values).toEqual({ views: 2840, reach: 1915, likes: 143, comments: 17, shares: 6, saves: null });
    expect(calls).toHaveLength(1);
    expect(path(calls[0]!)).toBe(POST_ID);
    const fields = calls[0]!.searchParams.get('fields');
    expect(fields).toContain('insights.metric(post_media_view,post_total_media_view_unique)');
    expect(fields).toContain('reactions.summary(total_count).limit(0)');
    expect(fields).toContain('comments.summary(total_count).limit(0)');
    expect(fields).not.toMatch(/post_impressions/);
    expect(calls[0]!.searchParams.get('appsecret_proof')).toBe(appSecretProof(TOKEN, SECRET));
  });

  it('[MET-01.2] post sem `shares` (nunca compartilhado) conta 0 compartilhamentos', async () => {
    const body = fixture('insights-post');
    delete body.shares;
    graph(ok(body));

    await expect(insights.postMetrics(credentials, POST_ID, 'TEXT')).resolves.toMatchObject({ shares: 0 });
  });

  it('[MET-01.2] métrica recusada (#100): nova chamada só com as contagens; views e alcance nulos', async () => {
    const calls = graph(fail('metricRejected'), ok(fixture('insights-post-counts')));

    const values = await insights.postMetrics(credentials, POST_ID, 'LINK');

    expect(values).toEqual({ views: null, reach: null, likes: 143, comments: 17, shares: 0, saves: null });
    expect(calls[1]!.searchParams.get('fields')).not.toContain('insights');
  });

  it.each(['permission', 'permissionScope'])(
    '[MET-01.6] %s (#10/#200) vira InsightsPermissionError, nunca reconexão',
    async (name) => {
      graph(fail(name, 403));

      const error = await insights.postMetrics(credentials, POST_ID, 'PHOTO').catch((e: unknown) => e);

      expect(error).toBeInstanceOf(InsightsPermissionError);
      expect(error).not.toBeInstanceOf(ProviderAuthError);
    },
  );

  it('[MET-01.7] post apagado na rede (#100/33) vira InsightsTargetGoneError', async () => {
    graph(fail('postGone'));

    await expect(insights.postMetrics(credentials, POST_ID, 'PHOTO')).rejects.toBeInstanceOf(
      InsightsTargetGoneError,
    );
  });

  it('[MET-01.5] token recusado (#190): ProviderAuthError', async () => {
    graph(fail('tokenExpired', 401));

    await expect(insights.postMetrics(credentials, POST_ID, 'PHOTO')).rejects.toMatchObject({
      name: 'ProviderAuthError',
      reason: 'TOKEN_EXPIRED',
    });
  });

  it('[MET-01.4] limite da Página (#32) e 5xx viram ProviderTemporaryError', async () => {
    graph(fail('rateLimit'));
    await expect(insights.postMetrics(credentials, POST_ID, 'PHOTO')).rejects.toMatchObject({
      kind: 'RATE_LIMITED',
    });

    graph({ status: 500, body: {} });
    await expect(insights.postMetrics(credentials, POST_ID, 'PHOTO')).rejects.toBeInstanceOf(
      ProviderTemporaryError,
    );
  });
});

describe('FacebookInsights.accountMetrics', () => {
  const { since, until } = lastCompleteMetaDays(new Date('2026-12-14T12:00:00Z'), 2);

  it('[MET-02.1] seguidores e a série diária da Página, no dia da Meta (end_time − 1 dia)', async () => {
    const calls = graph(ok(page.followers), ok(page.insights));

    const result = await insights.accountMetrics(credentials, since, until);

    expect(result).toEqual({
      followers: 8721,
      days: [
        { date: '2026-12-11', reach: 3100, views: 6400 },
        { date: '2026-12-12', reach: 2750, views: 5900 },
      ],
    });
    expect(calls[0]!.searchParams.get('fields')).toBe('followers_count');
    const query = calls[1]!.searchParams;
    expect(path(calls[1]!)).toBe(`${PAGE}/insights`);
    expect(query.get('metric')).toBe('page_total_media_view_unique,page_media_view');
    expect(query.get('period')).toBe('day');
    expect(query.get('since')).toBe(String(since.getTime() / 1000));
    expect(query.get('until')).toBe(String(until.getTime() / 1000));
    expect(query.get('metric')).not.toMatch(/page_impressions/);
  });

  it('[MET-02.3][MET-01.6] sem read_insights: InsightsPermissionError', async () => {
    graph(ok(page.followers), fail('permissionScope', 403));

    await expect(insights.accountMetrics(credentials, since, until)).rejects.toBeInstanceOf(
      InsightsPermissionError,
    );
  });

  it('[MET-02.1] métrica diária recusada: mantém os seguidores e devolve os dias vazios', async () => {
    graph(ok(page.followers), fail('metricRejected'));

    await expect(insights.accountMetrics(credentials, since, until)).resolves.toEqual({
      followers: 8721,
      days: [],
    });
  });
});
