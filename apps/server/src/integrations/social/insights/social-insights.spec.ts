import { describe, expect, it } from 'vitest';
import { ProviderAuthError, ProviderTemporaryError } from '../social-provider';
import { FakeInsights } from './fake.insights';
import {
  InsightsPermissionError,
  InsightsTargetGoneError,
  lastCompleteMetaDays,
  metaDate,
  metaDayStart,
  metaDayWindows,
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
