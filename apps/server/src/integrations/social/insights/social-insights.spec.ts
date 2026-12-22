import { describe, expect, it } from 'vitest';
import { ProviderAuthError, ProviderTemporaryError } from '../social-provider';
import { FakeInsights } from './fake.insights';
import {
  httpsUrl,
  InsightsPermissionError,
  InsightsTargetGoneError,
  lastCompleteMetaDays,
  metaDate,
  metaDayStart,
  metaDayWindows,
  metaRangeWindows,
  type NativePost,
  pageSize,
} from './social-insights';

const credentials = { accountId: 'acc-1', externalId: 'ext-1', accessToken: 'token' };

describe('dia da Meta (horário do Pacífico)', () => {
  it('[MET-02.1] começo do dia no inverno (UTC−8) e no verão (UTC−7)', () => {
    expect(metaDayStart('2026-12-12').toISOString()).toBe('2026-12-12T08:00:00.000Z');
    expect(metaDayStart('2026-07-01').toISOString()).toBe('2026-07-01T07:00:00.000Z');
  });

  it('[MET-02.1] os dois últimos dias completos antes de agora', () => {
    const { since, until } = lastCompleteMetaDays(new Date('2026-12-14T05:00:00Z'), 2);
    // 14/12 05:00 UTC ainda é 13/12 no Pacífico: os dias completos são 11 e 12.
    expect(metaDate(since)).toBe('2026-12-11');
    expect(until.toISOString()).toBe('2026-12-13T08:00:00.000Z');
  });

  it('[MET-02.1] janelas de um dia atravessando a troca de horário', () => {
    const windows = metaDayWindows(metaDayStart('2026-11-01'), metaDayStart('2026-11-03'));
    expect(windows.map((w) => w.date)).toEqual(['2026-11-01', '2026-11-02']);
    expect(windows[0]!.until.toISOString()).toBe('2026-11-02T08:00:00.000Z');
  });
});

describe('FakeInsights', () => {
  it('[MET-NF4] valores configuráveis por post e saves nulo no Facebook', async () => {
    const fake = new FakeInsights('FACEBOOK');
    fake.postValues.set('p1', { views: 5, reach: 4, likes: 3, comments: 2, shares: 1, saves: 9 });

    await expect(fake.postMetrics(credentials, 'p1', 'PHOTO')).resolves.toEqual({
      views: 5,
      reach: 4,
      likes: 3,
      comments: 2,
      shares: 1,
      saves: null,
    });
    expect(fake.postCalls).toEqual([{ accountId: 'acc-1', externalPostId: 'p1', format: 'PHOTO' }]);
  });

  it('[MET-NF4] roteiro de erros na ordem, depois volta ao normal', async () => {
    const fake = new FakeInsights('INSTAGRAM').willPost(
      { type: 'permission' },
      { type: 'gone' },
      { type: 'auth', reason: 'TOKEN_EXPIRED' },
      { type: 'temporary', kind: 'RATE_LIMITED' },
    );
    const call = () => fake.postMetrics(credentials, 'p1', 'PHOTO');

    await expect(call()).rejects.toBeInstanceOf(InsightsPermissionError);
    await expect(call()).rejects.toBeInstanceOf(InsightsTargetGoneError);
    await expect(call()).rejects.toBeInstanceOf(ProviderAuthError);
    await expect(call()).rejects.toBeInstanceOf(ProviderTemporaryError);
    await expect(call()).resolves.toMatchObject({ reach: 80 });
  });

  it('[MET-NF4] conta: seguidores e um dia por dia da Meta pedido', async () => {
    const fake = new FakeInsights('INSTAGRAM');
    const { since, until } = lastCompleteMetaDays(new Date('2026-12-14T12:00:00Z'), 2);

    await expect(fake.accountMetrics(credentials, since, until)).resolves.toEqual({
      followers: 1000,
      days: [
        { date: '2026-12-12', reach: 500, views: 900 },
        { date: '2026-12-13', reach: 500, views: 900 },
      ],
    });
  });
});

describe('auxiliares do histórico (spec 15)', () => {
  it('[HIS-02.1] tamanho da página: o que falta para o limite, até o máximo da rede', () => {
    expect(pageSize(100, 0, 20)).toBe(20);
    expect(pageSize(100, 95, 20)).toBe(5);
    expect(pageSize(3, 0, 50)).toBe(3);
  });

  it('[HIS-02.4] só URLs https servem de capa ou link', () => {
    expect(httpsUrl('https://cdn.example.com/a.jpg')).toBe('https://cdn.example.com/a.jpg');
    expect(httpsUrl('http://cdn.example.com/a.jpg')).toBeNull();
    expect(httpsUrl('file:///etc/passwd')).toBeNull();
    expect(httpsUrl('não é url')).toBeNull();
    expect(httpsUrl(undefined)).toBeNull();
  });

  it('[HIS-03.4] janelas de até N dias da Meta, contíguas, cobrindo [since, until)', () => {
    const since = metaDayStart('2026-09-14');
    const until = metaDayStart('2026-12-13');
    const windows = metaRangeWindows(since, until, 30);
    expect(windows.map((w) => [metaDate(w.since), metaDate(w.until)])).toEqual([
      ['2026-09-14', '2026-10-14'],
      ['2026-10-14', '2026-11-13'],
      ['2026-11-13', '2026-12-13'],
    ]);
    expect(windows[0]!.since).toEqual(since);
    expect(windows.at(-1)!.until).toEqual(until);
  });
});

describe('FakeInsights: histórico (spec 15)', () => {
  const post = (id: string, iso: string): NativePost => ({
    externalId: id,
    publishedAt: new Date(iso),
    caption: id,
    format: 'PHOTO',
    permalink: null,
    coverUrl: null,
    metrics: null,
  });

  it('[HIS-02.1] posts por conta, do mais novo ao mais velho, paginados pelo limit e filtrados por since', async () => {
    const fake = new FakeInsights('INSTAGRAM');
    fake.nativePosts.set('acc-1', [
      post('a', '2026-12-01T00:00:00Z'),
      post('c', '2026-12-03T00:00:00Z'),
      post('b', '2026-12-02T00:00:00Z'),
      post('old', '2025-01-01T00:00:00Z'),
    ]);
    const since = new Date('2026-01-01T00:00:00Z');

    const first = await fake.listNativePosts(credentials, { since, cursor: null, limit: 2 });
    expect(first.posts.map((p) => p.externalId)).toEqual(['c', 'b']);
    expect(first.nextCursor).toBe('2');
    const second = await fake.listNativePosts(credentials, { since, cursor: first.nextCursor, limit: 2 });
    expect(second).toMatchObject({ nextCursor: null });
    expect(second.posts.map((p) => p.externalId)).toEqual(['a']);
    expect(fake.listCalls).toHaveLength(2);

    fake.willList({ type: 'permission' });
    await expect(fake.listNativePosts(credentials, { since, cursor: null, limit: 2 })).rejects.toBeInstanceOf(
      InsightsPermissionError,
    );

    fake.reset();
    await expect(fake.listNativePosts(credentials, { since, cursor: null, limit: 2 })).resolves.toEqual({
      posts: [],
      nextCursor: null,
    });
    expect(fake.listCalls).toHaveLength(1);
  });

  it('[HIS-03.4] histórico configurável por conta; sem configuração, dayValues sem seguidores (TikTok vazio)', async () => {
    const range = { since: metaDayStart('2026-12-10'), until: metaDayStart('2026-12-12') };
    const fake = new FakeInsights('YOUTUBE');
    await expect(fake.accountHistory(credentials, range)).resolves.toEqual([
      { date: '2026-12-10', reach: 500, views: 900, followers: null },
      { date: '2026-12-11', reach: 500, views: 900, followers: null },
    ]);
    fake.historyDays.set('acc-1', [
      { date: '2026-12-09', reach: null, views: 1, followers: 10 },
      { date: '2026-12-11', reach: null, views: 2, followers: 12 },
    ]);
    await expect(fake.accountHistory(credentials, range)).resolves.toEqual([
      { date: '2026-12-11', reach: null, views: 2, followers: 12 },
    ]);
    await expect(new FakeInsights('TIKTOK').accountHistory(credentials, range)).resolves.toEqual([]);
  });
});
