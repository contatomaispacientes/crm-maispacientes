import { Inject, Injectable } from '@nestjs/common';
import { SOCIAL_AUTH_PROVIDERS, type SocialAuthProvider } from '@crmsociais/shared';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { FakeSocialProvider } from './fake.provider';
import { MetaFacebookProvider } from './meta-facebook.provider';
import { ProviderNotConfiguredError, type SocialProvider } from './social-provider';

/** Variável que indica as credenciais de cada provedor (o par é garantido pelo `envSchema`). */
const CREDENTIAL = {
  META_FACEBOOK: 'META_APP_ID',
  META_INSTAGRAM: 'INSTAGRAM_APP_ID',
  TIKTOK: 'TIKTOK_CLIENT_KEY',
  GOOGLE: 'GOOGLE_CLIENT_ID',
} as const satisfies Record<SocialAuthProvider, keyof Env>;

/** Adapters reais; cada tarefa de rede registra o seu. */
const ADAPTERS: Partial<Record<SocialAuthProvider, (env: Env) => SocialProvider>> = {
  META_FACEBOOK: (env) =>
    new MetaFacebookProvider({
      appId: env.META_APP_ID!,
      appSecret: env.META_APP_SECRET!,
      graphVersion: env.META_GRAPH_VERSION,
    }),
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
      if (!env[CREDENTIAL[provider]]) continue;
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
