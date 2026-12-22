/** Contrato das métricas do YouTube contra respostas em `test/fixtures/social/youtube/insights-*`. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderAuthError, ProviderTemporaryError } from '../social-provider';
import {
  InsightsPermissionError,
  InsightsTargetGoneError,
  lastCompleteMetaDays,
  metaDayStart,
  type PublishCredentials,
} from './social-insights';
import { YouTubeInsights } from './youtube.insights';

const TOKEN = 'token-do-google';
const CHANNEL = 'UC0000000000000000000001';
const VIDEO = 'dQw4w9WgXcQ';

const FIXTURES = join(__dirname, '../../../../test/fixtures/social/youtube');
const fixture = (name: string) => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
const errors = fixture('insights-errors');
const video = fixture('insights-video');
const channel = fixture('insights-channel');

type Reply = { status?: number; body: unknown };

/** Responde as chamadas na ordem e guarda o endereço e os cabeçalhos pedidos. */
const google = (...replies: Reply[]) => {
  const calls: { url: URL; headers: Headers }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      expect(init?.method ?? 'GET').toBe('GET');
      calls.push({ url: new URL(input), headers: new Headers(init?.headers) });
      const reply = replies[calls.length - 1];
      if (!reply) throw new Error('chamada a mais');
      return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
    }),
  );
  return calls;
};

const ok = (body: unknown): Reply => ({ body });
const fail = (name: string): Reply => ({ status: errors[name].error.code, body: errors[name] });

const insights = new YouTubeInsights();
const credentials: PublishCredentials = { accountId: 'acc-1', externalId: CHANNEL, accessToken: TOKEN };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('YouTubeInsights.postMetrics', () => {
  it('[MTY-01.2] views, likes e comments de statistics (texto → número); reach, shares e saves nulos', async () => {
    const calls = google(ok(video.full));

    const values = await insights.postMetrics(credentials, VIDEO, 'VIDEO');

    expect(values).toEqual({
      views: 15230,
      reach: null,
      likes: 842,
      comments: 57,
      shares: null,
      saves: null,
    });
    expect(calls).toHaveLength(1);
    const { url, headers } = calls[0]!;
    expect(`${url.origin}${url.pathname}`).toBe('https://www.googleapis.com/youtube/v3/videos');
    expect(url.searchParams.get('part')).toBe('statistics');
    expect(url.searchParams.get('id')).toBe(VIDEO);
    // [MTY-NF2] o token vai só no cabeçalho, nunca na URL.
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(url.toString()).not.toContain(TOKEN);
  });

  it('[MTY-01.2] curtidas ocultas e comentários desligados (campos ausentes) ficam nulos, não zero', async () => {
    google(ok(video.hiddenCounts));

    await expect(insights.postMetrics(credentials, VIDEO, 'VIDEO')).resolves.toEqual({
      views: 980,
      reach: null,
      likes: null,
      comments: null,
      shares: null,
      saves: null,
    });
  });

  it('[MTY-01.2] vídeo ausente de items vira InsightsTargetGoneError', async () => {
    google(ok(video.gone));

    await expect(insights.postMetrics(credentials, VIDEO, 'VIDEO')).rejects.toBeInstanceOf(
      InsightsTargetGoneError,
    );
  });

  it('[MTY-01.2] 404 videoNotFound vira InsightsTargetGoneError', async () => {
    google(fail('videoNotFound'));

    await expect(insights.postMetrics(credentials, VIDEO, 'VIDEO')).rejects.toBeInstanceOf(
      InsightsTargetGoneError,
    );
  });

  it.each(['insufficientPermissions', 'forbidden'])(
    '[MTY-01.3] 403 %s vira InsightsPermissionError, nunca reconexão',
    async (name) => {
      google(fail(name));

      const error = await insights.postMetrics(credentials, VIDEO, 'VIDEO').catch((e: unknown) => e);

      expect(error).toBeInstanceOf(InsightsPermissionError);
      expect(error).not.toBeInstanceOf(ProviderAuthError);
    },
  );

  it('[MTY-01.2] 401 é temporário: a renovação do token decide a reconexão', async () => {
    google(fail('authError'));

    const error = await insights.postMetrics(credentials, VIDEO, 'VIDEO').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderTemporaryError);
    expect(error).not.toBeInstanceOf(ProviderAuthError);
  });

  it.each(['quotaExceeded', 'rateLimitExceeded', 'userRateLimitExceeded'])(
    '[MTY-01.2] 403 %s vira ProviderTemporaryError RATE_LIMITED',
    async (name) => {
      google(fail(name));

      await expect(insights.postMetrics(credentials, VIDEO, 'VIDEO')).rejects.toMatchObject({
        name: 'ProviderTemporaryError',
        kind: 'RATE_LIMITED',
      });
    },
  );

  it('[MTY-01.2] 429 vira RATE_LIMITED e 5xx vira ProviderTemporaryError', async () => {
    google({ status: 429, body: {} });
    await expect(insights.postMetrics(credentials, VIDEO, 'VIDEO')).rejects.toMatchObject({
      kind: 'RATE_LIMITED',
    });

    google({ status: 503, body: {} });
    await expect(insights.postMetrics(credentials, VIDEO, 'VIDEO')).rejects.toBeInstanceOf(
      ProviderTemporaryError,
    );
  });
});

describe('YouTubeInsights.accountMetrics', () => {
  const { since, until } = lastCompleteMetaDays(new Date('2026-12-13T12:00:00Z'), insights.dailyWindowDays);

  it('[MTY-02.1] janela de cinco dias completos do Pacífico (a Analytics atrasa até ~72 h)', () => {
    expect(insights.dailyWindowDays).toBe(5);
  });

  it('[MTY-02.1] inscritos do canal e visualizações dos dias que a Analytics já tem, reach nulo', async () => {
    const calls = google(ok(channel.statistics), ok(channel.views));

    const result = await insights.accountMetrics(credentials, since, until);

    expect(result).toEqual({
      followers: 12300,
      days: [
        { date: '2026-12-10', reach: null, views: 1320 },
        { date: '2026-12-11', reach: null, views: 1180 },
        { date: '2026-12-12', reach: null, views: 1405 },
      ],
    });
    const [channelCall, reportCall] = calls;
    expect(channelCall!.url.pathname).toBe('/youtube/v3/channels');
    expect(channelCall!.url.searchParams.get('part')).toBe('statistics');
    expect(channelCall!.url.searchParams.get('id')).toBe(CHANNEL);
    const query = reportCall!.url.searchParams;
    expect(`${reportCall!.url.origin}${reportCall!.url.pathname}`).toBe(
      'https://youtubeanalytics.googleapis.com/v2/reports',
    );
    expect(query.get('ids')).toBe('channel==MINE');
    expect(query.get('metrics')).toBe('views');
    expect(query.get('dimensions')).toBe('day');
    // `until` exclusivo: o último dia pedido é o anterior.
    expect(query.get('startDate')).toBe('2026-12-08');
    expect(query.get('endDate')).toBe('2026-12-12');
    for (const call of calls) {
      expect(call.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
      expect(call.url.toString()).not.toContain(TOKEN);
    }
  });

  it('[MTY-02.1] inscritos ocultos (hiddenSubscriberCount) ficam nulos', async () => {
    google(ok(channel.hiddenSubscribers), ok(channel.views));

    await expect(insights.accountMetrics(credentials, since, until)).resolves.toMatchObject({
      followers: null,
    });
  });

  it('[MTY-02.1] dias ainda não processados pela Analytics ficam fora (a próxima coleta completa)', async () => {
    google(ok(channel.statistics), ok(channel.viewsPartial));

    await expect(insights.accountMetrics(credentials, since, until)).resolves.toEqual({
      followers: 12300,
      days: [{ date: '2026-12-10', reach: null, views: 1320 }],
    });
  });

  it.each(['insufficientPermissions', 'forbidden'])(
    '[MTY-01.3] Analytics sem permissão (403 %s): mantém os inscritos e avisa permissionMissing',
    async (name) => {
      google(ok(channel.statistics), fail(name));

      await expect(insights.accountMetrics(credentials, since, until)).resolves.toEqual({
        followers: 12300,
        days: [],
        permissionMissing: true,
      });
    },
  );

  it('[MTY-02.1] relatório indisponível (400): mantém os inscritos e devolve os dias vazios', async () => {
    google(ok(channel.statistics), fail('reportUnavailable'));

    await expect(insights.accountMetrics(credentials, since, until)).resolves.toEqual({
      followers: 12300,
      days: [],
    });
  });

  it('[MTY-01.3] canal sem permissão (403 insufficientPermissions): InsightsPermissionError', async () => {
    google(fail('insufficientPermissions'));

    await expect(insights.accountMetrics(credentials, since, until)).rejects.toBeInstanceOf(
      InsightsPermissionError,
    );
  });

  it('[MTY-02.1] 401 (temporário) e cota esgotada na conta', async () => {
    google(fail('authError'));
    await expect(insights.accountMetrics(credentials, since, until)).rejects.toBeInstanceOf(
      ProviderTemporaryError,
    );

    google(ok(channel.statistics), fail('quotaExceeded'));
    await expect(insights.accountMetrics(credentials, since, until)).rejects.toMatchObject({
      kind: 'RATE_LIMITED',
    });
  });

  it('[MTY-02.1] canal ausente de items: ProviderAuthError ACCOUNT_UNAVAILABLE', async () => {
    google(ok({ items: [] }));

    await expect(insights.accountMetrics(credentials, since, until)).rejects.toMatchObject({
      name: 'ProviderAuthError',
      reason: 'ACCOUNT_UNAVAILABLE',
    });
  });
});

describe('YouTubeInsights.listNativePosts (spec 15)', () => {
  const history = fixture('history');
  const since = new Date('2026-01-01T00:00:00Z');

  it('[HIS-02.1] playlist de envios, lotes de videos.list, só públicos, para ao passar de since', async () => {
    const calls = google(
      ok(history.channelUploads),
      ok(history.playlistPage1),
      ok(history.videosPage1),
      ok(history.playlistPage2),
      ok(history.videosPage2),
    );

    const result = await insights.listNativePosts(credentials, { since, cursor: null, limit: 100 });

    expect(result.nextCursor).toBeNull();
    // O privado fica fora; o anterior a `since` encerra a lista.
    expect(result.posts.map((post) => post.externalId)).toEqual([
      'vid00000001',
      'vid00000003',
      'vid00000004',
    ]);
    expect(result.posts[0]).toEqual({
      externalId: 'vid00000001',
      publishedAt: new Date('2026-12-15T15:00:00Z'),
      caption: 'Como se preparar para a endoscopia\n\nPasso a passo do preparo.',
      format: 'VIDEO',
      permalink: 'https://www.youtube.com/watch?v=vid00000001',
      // A maior miniatura do snippet.
      coverUrl: 'https://i.ytimg.com/vi/vid00000001/maxresdefault.jpg',
      metrics: { views: 2300, reach: null, likes: 140, comments: 12, shares: null, saves: null },
    });
    // Sem miniaturas: capa nula; contadores ausentes: nulos.
    expect(result.posts[1]).toMatchObject({
      caption: 'Short: dica do dia',
      coverUrl: null,
      metrics: { views: 910, likes: null, comments: null },
    });

    const [channelCall, playlistCall, videosCall, playlist2Call] = calls;
    expect(channelCall!.url.pathname).toBe('/youtube/v3/channels');
    expect(channelCall!.url.searchParams.get('part')).toBe('contentDetails');
    expect(channelCall!.url.searchParams.get('id')).toBe(CHANNEL);
    expect(playlistCall!.url.pathname).toBe('/youtube/v3/playlistItems');
    expect(playlistCall!.url.searchParams.get('playlistId')).toBe('UU0000000000000000000001');
    expect(playlistCall!.url.searchParams.get('maxResults')).toBe('50');
    expect(playlistCall!.url.searchParams.get('pageToken')).toBeNull();
    expect(videosCall!.url.pathname).toBe('/youtube/v3/videos');
    expect(videosCall!.url.searchParams.get('part')).toBe('snippet,statistics,status');
    expect(videosCall!.url.searchParams.get('id')).toBe('vid00000001,vid00000002,vid00000003');
    expect(playlist2Call!.url.searchParams.get('pageToken')).toBe('EAAaBlBUOkNESQ');
    for (const call of calls) {
      expect(call.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
      expect(call.url.toString()).not.toContain(TOKEN);
    }
  });

  it('[HIS-03.1] métricas do statistics na própria lista, sem chamada por vídeo; limit devolve o pageToken', async () => {
    const calls = google(ok(history.channelUploads), ok(history.playlistPage1), ok(history.videosPage1));

    const result = await insights.listNativePosts(credentials, { since, cursor: 'EAAaPrev', limit: 2 });

    expect(result.posts).toHaveLength(2);
    expect(result.posts[0]!.metrics).toEqual({
      views: 2300,
      reach: null,
      likes: 140,
      comments: 12,
      shares: null,
      saves: null,
    });
    expect(calls).toHaveLength(3);
    expect(calls[1]!.url.searchParams.get('maxResults')).toBe('2');
    expect(calls[1]!.url.searchParams.get('pageToken')).toBe('EAAaPrev');
    expect(result.nextCursor).toBe('EAAaBlBUOkNESQ');
  });

  it('[HIS-02.1] canal sem playlist de envios: ACCOUNT_UNAVAILABLE; sem permissão: InsightsPermissionError', async () => {
    google(ok({ items: [] }));
    await expect(
      insights.listNativePosts(credentials, { since, cursor: null, limit: 10 }),
    ).rejects.toMatchObject({ name: 'ProviderAuthError', reason: 'ACCOUNT_UNAVAILABLE' });

    google(fail('insufficientPermissions'));
    await expect(
      insights.listNativePosts(credentials, { since, cursor: null, limit: 10 }),
    ).rejects.toBeInstanceOf(InsightsPermissionError);

    google(ok(history.channelUploads), fail('quotaExceeded'));
    await expect(
      insights.listNativePosts(credentials, { since, cursor: null, limit: 10 }),
    ).rejects.toMatchObject({ kind: 'RATE_LIMITED' });
  });
});

describe('YouTubeInsights.accountHistory (spec 15)', () => {
  const history = fixture('history');
  const range = { since: metaDayStart('2026-12-10'), until: metaDayStart('2026-12-13') };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-16T20:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('[HIS-03.5] inscritos de cada dia = total atual − saldo dos dias seguintes; visualizações da Analytics', async () => {
    const calls = google(ok(channel.statistics), ok(history.analyticsHistory));

    const result = await insights.accountHistory(credentials, range);

    // Saldos: 10/12 +10, 11/12 +5, 12/12 +20, 13/12 +4, 14/12 0; total atual 12300.
    expect(result).toEqual([
      { date: '2026-12-10', reach: null, views: 1320, followers: 12271 },
      { date: '2026-12-11', reach: null, views: 1180, followers: 12276 },
      { date: '2026-12-12', reach: null, views: 1405, followers: 12296 },
    ]);
    const query = calls[1]!.url.searchParams;
    expect(query.get('ids')).toBe('channel==MINE');
    expect(query.get('metrics')).toBe('views,subscribersGained,subscribersLost');
    expect(query.get('dimensions')).toBe('day');
    expect(query.get('startDate')).toBe('2026-12-10');
    // O saldo vai até hoje (dia do Pacífico), não só até `until`.
    expect(query.get('endDate')).toBe('2026-12-16');
  });

  it('[HIS-03.5] inscritos ocultos ficam nulos; as visualizações continuam', async () => {
    google(ok(channel.hiddenSubscribers), ok(history.analyticsHistory));

    const result = await insights.accountHistory(credentials, range);

    expect(result.map((day) => [day.views, day.followers])).toEqual([
      [1320, null],
      [1180, null],
      [1405, null],
    ]);
  });

  it('[HIS-03.5] Analytics sem permissão vira InsightsPermissionError (importação PARTIAL); relatório indisponível, vazio', async () => {
    google(ok(channel.statistics), fail('insufficientPermissions'));
    await expect(insights.accountHistory(credentials, range)).rejects.toBeInstanceOf(InsightsPermissionError);

    google(ok(channel.statistics), fail('reportUnavailable'));
    await expect(insights.accountHistory(credentials, range)).resolves.toEqual([]);
  });
});
