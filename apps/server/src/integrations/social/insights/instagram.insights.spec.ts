/** Contrato das métricas do Instagram contra respostas em `test/fixtures/social/instagram/insights-*`. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appSecretProof } from '../http';
import { ProviderAuthError, ProviderTemporaryError } from '../social-provider';
import { InstagramInsights } from './instagram.insights';
import {
  InsightsPermissionError,
  InsightsTargetGoneError,
  lastCompleteMetaDays,
  type PublishCredentials,
} from './social-insights';

const SECRET = 'segredo-do-app';
const TOKEN = 'token-da-pagina';
const IG_USER = '17841400000000001';
const MEDIA_ID = '17920238422030506';

const FIXTURES = join(__dirname, '../../../../test/fixtures/social/instagram');
const fixture = (name: string) => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
const errors = fixture('insights-errors');
const user = fixture('insights-user');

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

const insights = new InstagramInsights({ appId: '111', appSecret: SECRET, configId: '' });
const credentials: PublishCredentials = { accountId: 'acc-1', externalId: IG_USER, accessToken: TOKEN };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('InstagramInsights.postMetrics', () => {
  it('[MET-01.2] lê as seis métricas canônicas dos insights da mídia (saved → saves)', async () => {
    const calls = graph(ok(fixture('insights-media')));

    const values = await insights.postMetrics(credentials, MEDIA_ID, 'PHOTO');

    expect(values).toEqual({ views: 1520, reach: 1204, likes: 87, comments: 9, shares: 4, saves: 12 });
    expect(calls).toHaveLength(1);
    expect(path(calls[0]!)).toBe(`${MEDIA_ID}/insights`);
    expect(calls[0]!.searchParams.get('metric')).toBe('views,reach,likes,comments,shares,saved');
    expect(calls[0]!.searchParams.get('appsecret_proof')).toBe(appSecretProof(TOKEN, SECRET));
    // Métricas desativadas pela Meta nunca são pedidas.
    expect(calls[0]!.searchParams.get('metric')).not.toMatch(/impressions|plays|video_views/);
  });

  it('[MET-01.2] métrica ausente na resposta fica nula, nunca zero', async () => {
    const body = fixture('insights-media');
    body.data = body.data.filter((item: { name: string }) => item.name !== 'views');
    graph(ok(body));

    const values = await insights.postMetrics(credentials, MEDIA_ID, 'REEL');

    expect(values.views).toBeNull();
    expect(values.reach).toBe(1204);
  });

  it('[MET-01.2] métrica recusada (#100): uma nova chamada só com alcance e contagens; o resto nulo', async () => {
    const calls = graph(fail('metricRejected'), ok(fixture('insights-media-fallback')));

    const values = await insights.postMetrics(credentials, MEDIA_ID, 'CAROUSEL');

    expect(values).toEqual({ views: null, reach: 1204, likes: 87, comments: 9, shares: null, saves: null });
    expect(path(calls[1]!)).toBe(MEDIA_ID);
    expect(calls[1]!.searchParams.get('fields')).toBe('like_count,comments_count,insights.metric(reach)');
  });

  it('[MET-01.2] o fallback recusado de novo é temporário (sem laço de fallback)', async () => {
    graph(fail('metricRejected'), fail('metricRejected'));

    await expect(insights.postMetrics(credentials, MEDIA_ID, 'PHOTO')).rejects.toBeInstanceOf(
      ProviderTemporaryError,
    );
  });

  it.each(['permission', 'permissionScope'])(
    '[MET-01.6] %s (#10/#200) vira InsightsPermissionError, nunca reconexão',
    async (name) => {
      graph(fail(name, 403));

      const error = await insights.postMetrics(credentials, MEDIA_ID, 'PHOTO').catch((e: unknown) => e);

      expect(error).toBeInstanceOf(InsightsPermissionError);
      expect(error).not.toBeInstanceOf(ProviderAuthError);
    },
  );

  it('[MET-01.7] mídia apagada na rede (#100/33) vira InsightsTargetGoneError', async () => {
    graph(fail('mediaGone'));

    await expect(insights.postMetrics(credentials, MEDIA_ID, 'PHOTO')).rejects.toBeInstanceOf(
      InsightsTargetGoneError,
    );
  });

  it('[MET-01.5] token recusado (#190) segue a regra geral: ProviderAuthError', async () => {
    graph(fail('tokenExpired', 401));

    await expect(insights.postMetrics(credentials, MEDIA_ID, 'PHOTO')).rejects.toMatchObject({
      name: 'ProviderAuthError',
      reason: 'TOKEN_EXPIRED',
    });
  });

  it('[MET-01.4] limite de uso vira ProviderTemporaryError RATE_LIMITED', async () => {
    graph(fail('rateLimit'));

    await expect(insights.postMetrics(credentials, MEDIA_ID, 'PHOTO')).rejects.toMatchObject({
      name: 'ProviderTemporaryError',
      kind: 'RATE_LIMITED',
    });
  });

  it('[MET-NF3] o token nunca aparece na mensagem do erro', async () => {
    graph(fail('tokenExpired', 401));

    const error = (await insights
      .postMetrics(credentials, MEDIA_ID, 'PHOTO')
      .catch((e: unknown) => e)) as Error;

    expect(error.message).not.toContain(TOKEN);
  });
});

describe('InstagramInsights.accountMetrics', () => {
  const { since, until } = lastCompleteMetaDays(new Date('2026-12-14T12:00:00Z'), 2);

  it('[MET-02.1] seguidores agora e alcance e visualizações de cada dia da Meta (total_value por dia)', async () => {
    const calls = graph(ok(user.followers), ok(user.day1), ok(user.day2));

    const result = await insights.accountMetrics(credentials, since, until);

    expect(result).toEqual({
      followers: 3412,
      days: [
        { date: '2026-12-12', reach: 2310, views: 5120 },
        { date: '2026-12-13', reach: 1980, views: 4470 },
      ],
    });
    expect(path(calls[0]!)).toBe(IG_USER);
    expect(calls[0]!.searchParams.get('fields')).toBe('followers_count');
    const day1 = calls[1]!.searchParams;
    expect(path(calls[1]!)).toBe(`${IG_USER}/insights`);
    expect(day1.get('metric')).toBe('reach,views');
    expect(day1.get('period')).toBe('day');
    expect(day1.get('metric_type')).toBe('total_value');
    // 12/12 00:00 e 13/12 00:00 no Pacífico (UTC−8).
    expect(day1.get('since')).toBe(String(Date.parse('2026-12-12T08:00:00Z') / 1000));
    expect(day1.get('until')).toBe(String(Date.parse('2026-12-13T08:00:00Z') / 1000));
    expect(calls[2]!.searchParams.get('until')).toBe(String(Date.parse('2026-12-14T08:00:00Z') / 1000));
  });

  it('[MET-02.3][MET-01.6] sem permissão de métricas da conta: InsightsPermissionError', async () => {
    graph(ok(user.followers), fail('permissionScope', 403));

    await expect(insights.accountMetrics(credentials, since, until)).rejects.toBeInstanceOf(
      InsightsPermissionError,
    );
  });

  it('[MET-02.1] métrica diária recusada: mantém os seguidores e devolve os dias vazios', async () => {
    graph(ok(user.followers), fail('metricRejected'));

    await expect(insights.accountMetrics(credentials, since, until)).resolves.toEqual({
      followers: 3412,
      days: [],
    });
  });

  it('[MET-02.3][MET-01.5] token recusado na conta: ProviderAuthError', async () => {
    graph(fail('tokenExpired', 401));

    await expect(insights.accountMetrics(credentials, since, until)).rejects.toBeInstanceOf(
      ProviderAuthError,
    );
  });
});
