import { Inject, Injectable } from '@nestjs/common';
import { SOCIAL_AUTH_PROVIDERS, type SocialAuthProvider } from '@crmsociais/shared';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { FakeSocialProvider } from './fake.provider';
import { GoogleYouTubeProvider } from './google-youtube.provider';
import { MetaFacebookProvider } from './meta-facebook.provider';
import { MetaInstagramProvider } from './meta-instagram.provider';
import { ProviderNotConfiguredError, type SocialProvider } from './social-provider';
import { TikTokProvider } from './tiktok.provider';

/**
 * Variáveis que configuram cada provedor (cada par é garantido pelo `envSchema`). Os dois da Meta
 * dividem o app e mudam só a configuração do login (ADR-019).
 */
const CREDENTIALS = {
  META_FACEBOOK: ['META_APP_ID', 'META_FACEBOOK_CONFIG_ID'],
  META_INSTAGRAM: ['META_APP_ID', 'META_INSTAGRAM_CONFIG_ID'],
  TIKTOK: ['TIKTOK_CLIENT_KEY'],
  GOOGLE: ['GOOGLE_CLIENT_ID'],
} as const satisfies Record<SocialAuthProvider, readonly (keyof Env)[]>;

const metaApp = (env: Env, configId: string | undefined) => ({
  appId: env.META_APP_ID!,
  appSecret: env.META_APP_SECRET!,
  configId: configId!,
  graphVersion: env.META_GRAPH_VERSION,
});

/** Adapters reais das quatro redes. */
const ADAPTERS: Partial<Record<SocialAuthProvider, (env: Env) => SocialProvider>> = {
  META_FACEBOOK: (env) => new MetaFacebookProvider(metaApp(env, env.META_FACEBOOK_CONFIG_ID)),
  META_INSTAGRAM: (env) => new MetaInstagramProvider(metaApp(env, env.META_INSTAGRAM_CONFIG_ID)),
  TIKTOK: (env) =>
    new TikTokProvider({ clientKey: env.TIKTOK_CLIENT_KEY!, clientSecret: env.TIKTOK_CLIENT_SECRET! }),
  GOOGLE: (env) =>
    new GoogleYouTubeProvider({ clientId: env.GOOGLE_CLIENT_ID!, clientSecret: env.GOOGLE_CLIENT_SECRET! }),
};

/**
 * Um adapter por provedor configurado (credenciais no ambiente **e** adapter existente).
 * Com `NODE_ENV=test` todos são o adapter falso: teste nenhum chama a rede (CON-NF2).
 */
@Injectable()
export class SocialProviderRegistry {
  private readonly providers = new Map<SocialAuthProvider, SocialProvider>();

  constructor(@Inject(ENV) env: Env) {
    for (const provider of SOCIAL_AUTH_PROVIDERS) {
      if (!CREDENTIALS[provider].every((name) => env[name])) continue;
      const adapter =
        env.NODE_ENV === 'test' ? new FakeSocialProvider(provider, env) : ADAPTERS[provider]?.(env);
      if (adapter) this.providers.set(provider, adapter);
    }
  }

  isConfigured(provider: SocialAuthProvider): boolean {
    return this.providers.has(provider);
  }

  configured(): SocialAuthProvider[] {
    return [...this.providers.keys()];
  }

  get(provider: SocialAuthProvider): SocialProvider {
    const adapter = this.providers.get(provider);
    if (!adapter) throw new ProviderNotConfiguredError(provider);
    return adapter;
  }
}
