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

describe('InstagramInsights.listNativePosts (spec 15)', () => {
  const history = fixture('history-media');
  const since = new Date('2026-01-01T00:00:00Z');

  it('[HIS-02.1] pagina pelo cursor after, mapeia o formato e para ao passar de since', async () => {
    const calls = graph(ok(history.page1), ok(history.page2));

    const page = await insights.listNativePosts(credentials, { since, cursor: null, limit: 100 });

    expect(page.nextCursor).toBeNull();
    expect(page.posts.map((post) => [post.externalId, post.format])).toEqual([
      ['17900000000000001', 'REEL'],
      ['17900000000000002', 'CAROUSEL'],
      ['17900000000000003', 'PHOTO'],
      ['17900000000000004', 'VIDEO'],
    ]);
    const [reel, carousel, photo, video] = page.posts;
    expect(reel).toEqual({
      externalId: '17900000000000001',
      publishedAt: new Date('2026-12-20T14:30:00Z'),
      caption: 'Reel sobre refluxo',
      format: 'REEL',
      permalink: 'https://www.instagram.com/reel/AAA111/',
      // Vídeo e reel: a miniatura, nunca o arquivo de vídeo.
      coverUrl: 'https://scontent.cdninstagram.com/v/reel-thumb.jpg?sig=x',
      metrics: { views: null, reach: null, likes: 120, comments: 8, shares: null, saves: null },
    });
    expect(carousel!.coverUrl).toBe('https://scontent.cdninstagram.com/v/carousel-1.jpg?sig=x');
    expect(video!.coverUrl).toBe('https://scontent.cdninstagram.com/v/video-thumb.jpg?sig=x');
    // Capa ausente (sem media_url) e legenda ausente: nulo e vazio, sem erro.
    expect(photo).toMatchObject({ caption: '', coverUrl: null });
    expect(photo!.metrics).toMatchObject({ likes: null, comments: 0 });

    expect(calls).toHaveLength(2);
    expect(path(calls[0]!)).toBe(`${IG_USER}/media`);
    expect(calls[0]!.searchParams.get('fields')).toBe(
      'id,caption,media_type,media_product_type,permalink,timestamp,thumbnail_url,media_url,like_count,comments_count',
    );
    expect(calls[0]!.searchParams.get('after')).toBeNull();
    expect(calls[1]!.searchParams.get('after')).toBe('QVFIUafter1');
    expect(calls[0]!.searchParams.get('appsecret_proof')).toBe(appSecretProof(TOKEN, SECRET));
  });

  it('[HIS-02.1] limit corta a página pedida e devolve o cursor para continuar', async () => {
    const calls = graph(ok(history.page1));

    const page = await insights.listNativePosts(credentials, { since, cursor: 'QVFIUprev', limit: 3 });

    expect(page.posts).toHaveLength(3);
    expect(page.nextCursor).toBe('QVFIUafter1');
    expect(calls[0]!.searchParams.get('limit')).toBe('3');
    expect(calls[0]!.searchParams.get('after')).toBe('QVFIUprev');
  });

  it('[HIS-02.1] última página (sem paging.next) encerra com nextCursor nulo', async () => {
    graph(ok(history.last));

    const page = await insights.listNativePosts(credentials, { since, cursor: 'QVFIUafter2', limit: 50 });

    expect(page.posts.map((post) => post.externalId)).toEqual(['17900000000000006']);
    expect(page.nextCursor).toBeNull();
  });

  it('[HIS-02.1] stories ficam fora da lista', async () => {
    const body = structuredClone(history.last);
    body.data.unshift({ ...body.data[0], id: '17900000000000099', media_product_type: 'STORY' });
    graph(ok(body));

    const page = await insights.listNativePosts(credentials, { since, cursor: null, limit: 50 });

    expect(page.posts.map((post) => post.externalId)).toEqual(['17900000000000006']);
  });

  it('[HIS-02.1] permissão negada na lista vira InsightsPermissionError; token vencido pede reconexão', async () => {
    graph(fail('permission', 403));
    await expect(
      insights.listNativePosts(credentials, { since, cursor: null, limit: 50 }),
    ).rejects.toBeInstanceOf(InsightsPermissionError);

    graph(fail('tokenExpired'));
    await expect(
      insights.listNativePosts(credentials, { since, cursor: null, limit: 50 }),
    ).rejects.toBeInstanceOf(ProviderAuthError);

    graph(fail('rateLimit'));
    await expect(
      insights.listNativePosts(credentials, { since, cursor: null, limit: 50 }),
    ).rejects.toBeInstanceOf(ProviderTemporaryError);
  });

  it('[HIS-03.1] mídia anterior à conta profissional: a lista traz as contagens e os insights recusados não quebram a coleta', async () => {
    graph(ok(history.page1));
    const page = await insights.listNativePosts(credentials, { since, cursor: null, limit: 3 });
    expect(page.posts[2]!.metrics).toMatchObject({ comments: 0 });

    // `postMetrics` da mesma mídia: #100/2108006 → só curtidas e comentários dos campos.
    const calls = graph({ status: 400, body: history.mediaBeforeBusiness }, ok(history.counts));
    await expect(insights.postMetrics(credentials, '17900000000000003', 'PHOTO')).resolves.toEqual({
      views: null,
      reach: null,
      likes: 41,
      comments: 2,
      shares: null,
      saves: null,
    });
    expect(calls).toHaveLength(2);
    expect(path(calls[1]!)).toBe('17900000000000003');
    expect(calls[1]!.searchParams.get('fields')).toBe('like_count,comments_count');
  });
});

describe('InstagramInsights.accountHistory (spec 15)', () => {
  it('[HIS-03.4] alcance e visualizações de cada dia da Meta, uma chamada por dia; seguidores nulos', async () => {
    const days = { since: new Date('2026-12-10T08:00:00Z'), until: new Date('2026-12-13T08:00:00Z') };
    const calls = graph(ok(user.day1), ok(user.day2), ok(user.day1));

    const result = await insights.accountHistory(credentials, days);

    expect(result).toEqual([
      { date: '2026-12-10', reach: 2310, views: 5120, followers: null },
      { date: '2026-12-11', reach: 1980, views: 4470, followers: null },
      { date: '2026-12-12', reach: 2310, views: 5120, followers: null },
    ]);
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(path(call)).toBe(`${IG_USER}/insights`);
      expect(call.searchParams.get('metric_type')).toBe('total_value');
    }
  });

  it('[HIS-03.4] métrica recusada devolve o histórico vazio; permissão negada propaga', async () => {
    const days = { since: new Date('2026-12-10T08:00:00Z'), until: new Date('2026-12-12T08:00:00Z') };
    graph(fail('metricRejected'));
    await expect(insights.accountHistory(credentials, days)).resolves.toEqual([]);

    graph(fail('permission', 403));
    await expect(insights.accountHistory(credentials, days)).rejects.toBeInstanceOf(InsightsPermissionError);
  });
});

describe('InstagramInsights.collabInvites (spec 16)', () => {
  it('[COL-03.1][COL-06.1] uma chamada em /{media-id}/collaborators; status sem diferenciar maiúsculas', async () => {
    const calls = graph(ok(fixture('collab-collaborators')));

    const invites = await insights.collabInvites(credentials, MEDIA_ID);

    expect(calls).toHaveLength(1);
    expect(path(calls[0]!)).toBe(`${MEDIA_ID}/collaborators`);
    expect(calls[0]!.searchParams.get('fields')).toBe('id,username,invite_status');
    expect(calls[0]!.searchParams.get('appsecret_proof')).toBe(appSecretProof(TOKEN, SECRET));
    expect(invites).toEqual([
      { username: 'dra.ana', status: 'ACCEPTED' },
      { username: 'clinica_x', status: 'PENDING' },
      { username: 'parceiro', status: 'DECLINED' },
      // Valor fora da lista (o "Accpeted" do exemplo da Meta) → UNKNOWN.
      { username: 'outro', status: 'UNKNOWN' },
    ]);
  });

  it('[COL-03.3] erro da rede é lançado para a coleta decidir (ela só registra no log)', async () => {
    graph({ status: 500, body: {} });
    await expect(insights.collabInvites(credentials, MEDIA_ID)).rejects.toBeInstanceOf(
      ProviderTemporaryError,
    );
  });
});
