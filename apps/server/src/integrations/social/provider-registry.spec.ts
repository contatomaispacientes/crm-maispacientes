import { describe, expect, it } from 'vitest';
import type { Env } from '../../config/env';
import { FakeSocialProvider } from './fake.provider';
import { GoogleYouTubeProvider } from './google-youtube.provider';
import { MetaFacebookProvider } from './meta-facebook.provider';
import { MetaInstagramProvider } from './meta-instagram.provider';
import { SocialProviderRegistry } from './provider-registry';
import { ProviderAuthError, ProviderNotConfiguredError, ProviderTemporaryError } from './social-provider';
import { TikTokProvider } from './tiktok.provider';

const env = (overrides: Partial<Env> = {}) => ({ NODE_ENV: 'test', ...overrides }) as Env;
const META = { META_APP_ID: 'id', META_APP_SECRET: 'segredo', META_FACEBOOK_CONFIG_ID: '1' };

describe('[CON-NF2] registro dos provedores', () => {
  it('[CON-NF2] sem credenciais o provedor fica não configurado', () => {
    const registry = new SocialProviderRegistry(env());
    expect(registry.configured()).toEqual([]);
    expect(registry.isConfigured('META_FACEBOOK')).toBe(false);
    expect(() => registry.get('META_FACEBOOK')).toThrow(ProviderNotConfiguredError);
  });

  it('[CON-NF2] em teste, o provedor com credenciais usa o adapter falso', () => {
    const registry = new SocialProviderRegistry(env(META));
    expect(registry.configured()).toEqual(['META_FACEBOOK']);
    const provider = registry.get('META_FACEBOOK');
    expect(provider).toBeInstanceOf(FakeSocialProvider);
    expect(provider.provider).toBe('META_FACEBOOK');
    expect(registry.get('META_FACEBOOK')).toBe(provider);
  });

  it.each(['development', 'production'] as const)(
    '[CON-NF2] o adapter falso não carrega em %s',
    (NODE_ENV) => {
      expect(() => new FakeSocialProvider('TIKTOK', { NODE_ENV })).toThrow(/NODE_ENV=test/);
      const registry = new SocialProviderRegistry(env({ ...META, NODE_ENV }));
      expect(registry.get('META_FACEBOOK')).toBeInstanceOf(MetaFacebookProvider);
      expect(registry.isConfigured('META_INSTAGRAM')).toBe(false);
      const both = new SocialProviderRegistry(env({ ...META, META_INSTAGRAM_CONFIG_ID: '2', NODE_ENV }));
      expect(both.get('META_INSTAGRAM')).toBeInstanceOf(MetaInstagramProvider);
      const tiktok = { TIKTOK_CLIENT_KEY: 'id', TIKTOK_CLIENT_SECRET: 'segredo', NODE_ENV };
      expect(new SocialProviderRegistry(env(tiktok)).get('TIKTOK')).toBeInstanceOf(TikTokProvider);
      const google = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'segredo', NODE_ENV };
      expect(new SocialProviderRegistry(env(google)).get('GOOGLE')).toBeInstanceOf(GoogleYouTubeProvider);
    },
  );
});

describe('[CON-NF2] adapter falso', () => {
  const fake = () => new FakeSocialProvider('TIKTOK', { NODE_ENV: 'test' });

  it('[CON-NF2] registra as chamadas e devolve o que o teste configurar', async () => {
    const provider = fake();
    provider.candidates = [];
    await expect(provider.exchangeCode({ code: 'c', redirectUri: 'r' })).resolves.toMatchObject({
      scopes: expect.arrayContaining(['video.publish']),
    });
    await expect(provider.listCandidates(provider.grant)).resolves.toEqual([]);
    expect(provider.calls.map((call) => call.method)).toEqual(['exchangeCode', 'listCandidates']);
  });

  it('[CON-NF2] falha uma vez com o erro pedido e volta ao normal; reset limpa tudo', async () => {
    const provider = fake();
    provider.failNext('refresh', new ProviderTemporaryError('TIMEOUT'));
    provider.failNext('checkAccount', new ProviderAuthError('PASSWORD_CHANGED'));
    await expect(provider.refresh!(provider.grant)).rejects.toBeInstanceOf(ProviderTemporaryError);
    await expect(provider.refresh!(provider.grant)).resolves.toMatchObject({
      accessToken: expect.any(String),
    });
    await expect(
      provider.checkAccount({
        grant: provider.grant,
        platform: 'TIKTOK',
        externalId: 'x',
        accountToken: null,
      }),
    ).rejects.toMatchObject({ reason: 'PASSWORD_CHANGED' });

    provider.candidates = [];
    provider.reset();
    expect(provider.calls).toEqual([]);
    expect(provider.candidates.length).toBeGreaterThan(0);
  });

  it.each(['META_FACEBOOK', 'META_INSTAGRAM'] as const)('[CON-05.1] %s não renova nem revoga', (provider) => {
    const meta = new FakeSocialProvider(provider, { NODE_ENV: 'test' });
    expect(meta.refresh).toBeUndefined();
    expect(meta.revoke).toBeUndefined();
  });

  it('[CON-05.1] só renova e revoga onde a rede permite', () => {
    expect(fake().refresh).toBeDefined();
    expect(fake().revoke).toBeDefined();
  });

  it('[CON-NF2] a URL de consentimento leva state, redirect_uri e o desafio PKCE', () => {
    const url = new URL(
      fake().authorizeUrl({ state: 's.1', redirectUri: 'https://app/cb', codeChallenge: 'abc' }),
    );
    expect(url.hostname).toBe('fake.social.invalid');
    expect(url.searchParams.get('state')).toBe('s.1');
    expect(url.searchParams.get('redirect_uri')).toBe('https://app/cb');
    expect(url.searchParams.get('code_challenge')).toBe('abc');
  });
});
