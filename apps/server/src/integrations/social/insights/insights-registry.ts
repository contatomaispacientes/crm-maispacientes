import type { SocialPlatform } from '@crmsociais/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { Env } from '../../../config/env';
import { ENV } from '../../../config/env.module';
import { FacebookInsights } from './facebook.insights';
import { FakeInsights } from './fake.insights';
import { InstagramInsights } from './instagram.insights';
import {
  INSIGHTS_PLATFORMS,
  InsightsNotConfiguredError,
  type InsightsPlatform,
  type SocialInsights,
} from './social-insights';
import { TikTokInsights } from './tiktok.insights';
import { YouTubeInsights } from './youtube.insights';

/**
 * Um adapter de métricas por rede (spec 04, seção 4.4). Com `NODE_ENV=test` todos são o falso:
 * teste nenhum chama a rede (MET-NF4, MTY-NF1). Fora dos testes, cada rede ganha o real quando o
 * app dela está configurado, como os publishers: Instagram e Facebook com o da Meta, TikTok com o
 * do TikTok e YouTube com o do Google (spec 10, seção 4.2).
 */
@Injectable()
export class InsightsRegistry {
  private readonly adapters = new Map<InsightsPlatform, SocialInsights>();

  constructor(@Inject(ENV) env: Env) {
    if (env.NODE_ENV === 'test') {
      for (const platform of INSIGHTS_PLATFORMS) this.adapters.set(platform, new FakeInsights(platform));
      return;
    }
    if (env.META_APP_ID && env.META_APP_SECRET) {
      // O `config_id` é só do login: as métricas não usam.
      const meta = {
        appId: env.META_APP_ID,
        appSecret: env.META_APP_SECRET,
        configId: '',
        graphVersion: env.META_GRAPH_VERSION,
      };
      this.adapters.set('INSTAGRAM', new InstagramInsights(meta));
      this.adapters.set('FACEBOOK', new FacebookInsights(meta));
    }
    if (env.TIKTOK_CLIENT_KEY && env.TIKTOK_CLIENT_SECRET) {
      this.adapters.set('TIKTOK', new TikTokInsights());
    }
    if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
      this.adapters.set('YOUTUBE', new YouTubeInsights());
    }
  }

  /** `true` para as redes com coleta (as quatro, spec 10). */
  supports(platform: SocialPlatform): platform is InsightsPlatform {
    return (INSIGHTS_PLATFORMS as readonly string[]).includes(platform);
  }

  get(platform: SocialPlatform): SocialInsights {
    const adapter = this.supports(platform) ? this.adapters.get(platform) : undefined;
    if (!adapter) throw new InsightsNotConfiguredError(platform);
    return adapter;
  }
}
