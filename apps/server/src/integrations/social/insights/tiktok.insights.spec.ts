/** Contrato das métricas do TikTok contra respostas em `test/fixtures/social/tiktok/insights-*`. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProviderAuthError, ProviderTemporaryError } from '../social-provider';
import { InsightsPermissionError, InsightsTargetGoneError, type PublishCredentials } from './social-insights';
import { TikTokInsights } from './tiktok.insights';

const TOKEN = 'token-do-tiktok';
const VIDEO_ID = '7450000000000000001';
const PUBLISH_ID = 'v_pub_file~v2-1.7450000000000000099';

const FIXTURES = join(__dirname, '../../../../test/fixtures/social/tiktok');
const fixture = (name: string) => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
const errors = fixture('insights-errors');
const statuses = fixture('insights-publish-status');

type Reply = { status?: number; body: unknown };
type Call = { url: URL; method: string; headers: Record<string, string>; body: unknown };

/** Responde as chamadas na ordem e guarda o que foi pedido. */
const api = (...replies: Reply[]) => {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      calls.push({
        url: new URL(input),
        method: init?.method ?? 'GET',
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      const reply = replies[calls.length - 1];
      if (!reply) throw new Error('chamada a mais');
      return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
    }),
  );
  return calls;
};

const ok = (body: unknown): Reply => ({ body });
const fail = (name: string, status = 400): Reply => ({ status, body: errors[name] });

const insights = new TikTokInsights();
const credentials: PublishCredentials = { accountId: 'acc-1', externalId: 'open-id-1', accessToken: TOKEN };
const since = new Date('2026-12-13T08:00:00Z');
const until = new Date('2026-12-15T08:00:00Z');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('TikTokInsights.postMetrics', () => {
  it('[MTY-01.2] views, likes, comments e shares do vídeo; reach e saves nulos', async () => {
    const calls = api(ok(fixture('insights-video')));

    const values = await insights.postMetrics(credentials, VIDEO_ID, 'VIDEO');

    expect(values).toEqual({ views: 12840, reach: null, likes: 931, comments: 47, shares: 22, saves: null });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call!.method).toBe('POST');
    expect(call!.url.origin + call!.url.pathname).toBe('https://open.tiktokapis.com/v2/video/query/');
    expect(call!.url.searchParams.get('fields')).toBe('id,view_count,like_count,comment_count,share_count');
    expect(call!.body).toEqual({ filters: { video_ids: [VIDEO_ID] } });
    expect(call!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    // O token só vai no cabeçalho, nunca na URL (MTY-NF2).
    expect(call!.url.toString()).not.toContain(TOKEN);
  });

  it('[MTY-01.2] contador ausente na resposta fica nulo, nunca zero', async () => {
    const body = fixture('insights-video');
    delete body.data.videos[0].share_count;
    api(ok(body));

    await expect(insights.postMetrics(credentials, VIDEO_ID, 'VIDEO')).resolves.toMatchObject({
      shares: null,
      views: 12840,
    });
  });

  it('[MTY-01.2] id do vídeo como número acima de 2^53 é comparado sem perder dígitos', async () => {
    const text = JSON.stringify(fixture('insights-video')).replace(`"${VIDEO_ID}"`, VIDEO_ID);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(text, { status: 200 })),
    );

    await expect(insights.postMetrics(credentials, VIDEO_ID, 'VIDEO')).resolves.toMatchObject({
      views: 12840,
    });
  });

  it('[MTY-01.4] publish_id de vídeo privado (SELF_ONLY): InsightsTargetGoneError sem chamar a rede', async () => {
    const calls = api();

    await expect(
      insights.postMetrics(credentials, PUBLISH_ID, 'VIDEO', { privateVideo: true }),
    ).rejects.toBeInstanceOf(InsightsTargetGoneError);
    expect(calls).toHaveLength(0);
  });

  it('[MTY-01.4] publish_id de vídeo não privado: resolve o id pelo status, coleta e devolve o id e o link', async () => {
    const video = fixture('insights-video');
    video.data.videos[0].share_url = `https://www.tiktok.com/@clinica/video/${VIDEO_ID}?is_from_webapp=1&sender_device=pc`;
    const calls = api(ok(statuses.PUBLISH_COMPLETE), ok(video));

    const result = await insights.postMetrics(credentials, PUBLISH_ID, 'VIDEO', { privateVideo: false });

    expect(result).toEqual({
      views: 12840,
      reach: null,
      likes: 931,
      comments: 47,
      shares: 22,
      saves: null,
      // Sem os parâmetros de rastreio do `share_url`.
      resolved: { externalId: VIDEO_ID, permalink: `https://www.tiktok.com/@clinica/video/${VIDEO_ID}` },
    });
    expect(calls).toHaveLength(2);
    const [status, query] = calls;
    expect(status!.method).toBe('POST');
    expect(status!.url.toString()).toBe('https://open.tiktokapis.com/v2/post/publish/status/fetch/');
    expect(status!.body).toEqual({ publish_id: PUBLISH_ID });
    expect(status!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(query!.body).toEqual({ filters: { video_ids: [VIDEO_ID] } });
    expect(query!.url.searchParams.get('fields')).toBe(
      'id,view_count,like_count,comment_count,share_count,share_url',
    );
  });

  it('[MTY-01.4] link fora do TikTok no share_url: só o id, sem link', async () => {
    const video = fixture('insights-video');
    video.data.videos[0].share_url = 'https://exemplo.com/video';
    api(ok(statuses.PUBLISH_COMPLETE), ok(video));

    await expect(insights.postMetrics(credentials, PUBLISH_ID, 'VIDEO')).resolves.toMatchObject({
      resolved: { externalId: VIDEO_ID, permalink: null },
    });
  });

  it('[MTY-01.4] publish_id ainda sem id público (moderação): ProviderTemporaryError, sem consultar o vídeo', async () => {
    const calls = api(ok(statuses.PUBLISH_COMPLETE_MODERATION));

    await expect(
      insights.postMetrics(credentials, PUBLISH_ID, 'VIDEO', { privateVideo: false }),
    ).rejects.toBeInstanceOf(ProviderTemporaryError);
    expect(calls).toHaveLength(1);
  });

  it('[MTY-01.4] publish_id com publicação FAILED: InsightsTargetGoneError', async () => {
    api(ok(statuses.FAILED));

    await expect(insights.postMetrics(credentials, PUBLISH_ID, 'VIDEO')).rejects.toBeInstanceOf(
      InsightsTargetGoneError,
    );
  });

  it('[MTY-01.3] permissão negada no status do publish_id: InsightsPermissionError', async () => {
    api(fail('scope_not_authorized', 401));

    await expect(insights.postMetrics(credentials, PUBLISH_ID, 'VIDEO')).rejects.toBeInstanceOf(
      InsightsPermissionError,
    );
  });

  it('[MTY-01.2] vídeo ausente de data.videos (post sumido): InsightsTargetGoneError', async () => {
    api(ok(fixture('insights-video-empty')));

    await expect(insights.postMetrics(credentials, VIDEO_ID, 'VIDEO')).rejects.toBeInstanceOf(
      InsightsTargetGoneError,
    );
  });

  it('[MTY-01.2] access_token_invalid: ProviderAuthError (reconexão)', async () => {
    api(fail('access_token_invalid', 401));

    await expect(insights.postMetrics(credentials, VIDEO_ID, 'VIDEO')).rejects.toMatchObject({
      name: 'ProviderAuthError',
      reason: 'TOKEN_REVOKED',
    });
  });

  it('[MTY-01.2] HTTP 401 sem código conhecido: ProviderAuthError', async () => {
    api({ status: 401, body: {} });

    await expect(insights.postMetrics(credentials, VIDEO_ID, 'VIDEO')).rejects.toBeInstanceOf(
      ProviderAuthError,
    );
  });

  it.each(['scope_not_authorized', 'scope_permission_missed'])(
    '[MTY-01.3] %s vira InsightsPermissionError, nunca reconexão',
    async (name) => {
      api(fail(name, 401));

      const error = await insights.postMetrics(credentials, VIDEO_ID, 'VIDEO').catch((e: unknown) => e);

      expect(error).toBeInstanceOf(InsightsPermissionError);
      expect(error).not.toBeInstanceOf(ProviderAuthError);
    },
  );

  it('[MTY-01.2] rate_limit_exceeded e 429: ProviderTemporaryError RATE_LIMITED', async () => {
    api(fail('rate_limit_exceeded'));
    await expect(insights.postMetrics(credentials, VIDEO_ID, 'VIDEO')).rejects.toMatchObject({
      name: 'ProviderTemporaryError',
      kind: 'RATE_LIMITED',
    });

    api({ status: 429, body: {} });
    await expect(insights.postMetrics(credentials, VIDEO_ID, 'VIDEO')).rejects.toMatchObject({
      kind: 'RATE_LIMITED',
    });
  });

  it('[MTY-01.2] 5xx: ProviderTemporaryError', async () => {
    api({ status: 503, body: {} });

    await expect(insights.postMetrics(credentials, VIDEO_ID, 'VIDEO')).rejects.toBeInstanceOf(
      ProviderTemporaryError,
    );
  });
});

describe('TikTokInsights.accountMetrics', () => {
  it('[MTY-02.1] seguidores do perfil, sem série diária; janela diária 0', async () => {
    const calls = api(ok(fixture('insights-user')));

    const result = await insights.accountMetrics(credentials, since, until);

    expect(result).toEqual({ followers: 4512, days: [] });
    expect(insights.dailyWindowDays).toBe(0);
    const [call] = calls;
    expect(call!.method).toBe('GET');
    expect(call!.url.origin + call!.url.pathname).toBe('https://open.tiktokapis.com/v2/user/info/');
    expect(call!.url.searchParams.get('fields')).toBe('follower_count');
    expect(call!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(call!.url.toString()).not.toContain(TOKEN);
  });

  it('[MTY-02.1] scope_not_authorized (user.info.stats) vira InsightsPermissionError', async () => {
    api(fail('scope_not_authorized', 401));

    await expect(insights.accountMetrics(credentials, since, until)).rejects.toBeInstanceOf(
      InsightsPermissionError,
    );
  });

  it('[MTY-02.1] access_token_invalid: ProviderAuthError; limite: temporário', async () => {
    api(fail('access_token_invalid', 401));
    await expect(insights.accountMetrics(credentials, since, until)).rejects.toBeInstanceOf(
      ProviderAuthError,
    );

    api(fail('rate_limit_exceeded', 429));
    await expect(insights.accountMetrics(credentials, since, until)).rejects.toMatchObject({
      kind: 'RATE_LIMITED',
    });
  });
});

describe('TikTokInsights.listNativePosts (spec 15)', () => {
  const history = fixture('history-videos');
  const sinceList = new Date('2025-01-01T00:00:00Z');

  it('[HIS-02.1] pagina por cursor (20 por página), formato VIDEO e para ao passar de since', async () => {
    const calls = api(ok(history.page1), ok(history.page2));

    const result = await insights.listNativePosts(credentials, {
      since: sinceList,
      cursor: null,
      limit: 100,
    });

    expect(result.nextCursor).toBeNull();
    expect(result.posts.map((post) => post.externalId)).toEqual([
      '7450000000000000011',
      '7450000000000000012',
      '7450000000000000013',
    ]);
    expect(result.posts.every((post) => post.format === 'VIDEO')).toBe(true);
    expect(result.posts[0]).toMatchObject({
      publishedAt: new Date(1766239200 * 1000),
      caption: 'Dica rápida sobre gastrite #saude',
      // Sem os parâmetros de rastreio do `share_url`.
      permalink: 'https://www.tiktok.com/@clinica/video/7450000000000000011',
      coverUrl: 'https://p16-sign.tiktokcdn-us.com/obj/cover-1.jpeg?x-expires=1&x-signature=y',
    });
    // Descrição vazia usa o título; capa ausente fica nula.
    expect(result.posts[1]).toMatchObject({ caption: 'Só com título', coverUrl: null });

    expect(calls).toHaveLength(2);
    const [first, second] = calls;
    expect(first!.method).toBe('POST');
    expect(`${first!.url.origin}${first!.url.pathname}`).toBe('https://open.tiktokapis.com/v2/video/list/');
    expect(first!.url.searchParams.get('fields')).toBe(
      'id,create_time,video_description,title,share_url,cover_image_url,view_count,like_count,comment_count,share_count',
    );
    expect(first!.body).toEqual({ max_count: 20 });
    expect(second!.body).toEqual({ max_count: 20, cursor: 1765375200000 });
    expect(first!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(first!.url.toString()).not.toContain(TOKEN);
  });

  it('[HIS-03.1] métricas da própria lista: views, likes, comments e shares; reach e saves nulos', async () => {
    const calls = api(ok(history.page1));

    const result = await insights.listNativePosts(credentials, { since: sinceList, cursor: null, limit: 2 });

    expect(result.posts[0]!.metrics).toEqual({
      views: 5400,
      reach: null,
      likes: 320,
      comments: 14,
      shares: 9,
      saves: null,
    });
    // Sem chamada extra por vídeo; o cursor continua de onde parou.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({ max_count: 2 });
    expect(result.nextCursor).toBe('1765375200000');
  });

  it('[HIS-02.1] has_more falso encerra; o cursor recebido vai no corpo', async () => {
    const calls = api(ok(history.last));

    const result = await insights.listNativePosts(credentials, {
      since: sinceList,
      cursor: '1733000000000',
      limit: 20,
    });

    expect(result).toEqual({ posts: [], nextCursor: null });
    expect(calls[0]!.body).toEqual({ max_count: 20, cursor: 1733000000000 });
  });

  it('[HIS-02.1] escopo negado vira InsightsPermissionError; token inválido pede reconexão', async () => {
    api(fail('scope_not_authorized', 401));
    await expect(
      insights.listNativePosts(credentials, { since: sinceList, cursor: null, limit: 20 }),
    ).rejects.toBeInstanceOf(InsightsPermissionError);

    api(fail('access_token_invalid', 401));
    await expect(
      insights.listNativePosts(credentials, { since: sinceList, cursor: null, limit: 20 }),
    ).rejects.toBeInstanceOf(ProviderAuthError);

    api(fail('rate_limit_exceeded', 429));
    await expect(
      insights.listNativePosts(credentials, { since: sinceList, cursor: null, limit: 20 }),
    ).rejects.toBeInstanceOf(ProviderTemporaryError);
  });
});

describe('TikTokInsights.accountHistory (spec 15)', () => {
  it('[HIS-03.5] não há histórico diário no TikTok: vazio, sem chamar a rede', async () => {
    const calls = api();

    await expect(insights.accountHistory(credentials, { since, until })).resolves.toEqual([]);
    expect(calls).toHaveLength(0);
  });
});
