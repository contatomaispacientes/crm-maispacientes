import { SOCIAL_PLATFORMS, type SocialPlatform } from '@crmsociais/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { Env } from '../../../config/env';
import { ENV } from '../../../config/env.module';
import { FakePublisher } from './fake.publisher';
import { FacebookPublisher } from './facebook.publisher';
import { InstagramPublisher } from './instagram.publisher';
import { TikTokPublisher } from './tiktok.publisher';
import { YouTubePublisher } from './youtube.publisher';
import { PublisherNotConfiguredError, type SocialPublisher } from './social-publisher';

/**
 * Um publisher por rede. Com `NODE_ENV=test` todos são o falso: teste nenhum chama a rede
 * (AGE-NF8). Fora dos testes, cada rede com o app configurado ganha o real.
 */
@Injectable()
export class PublisherRegistry {
  private readonly publishers = new Map<SocialPlatform, SocialPublisher>();

  constructor(@Inject(ENV) env: Env) {
    if (env.NODE_ENV === 'test') {
      for (const platform of SOCIAL_PLATFORMS) this.publishers.set(platform, new FakePublisher(platform));
      return;
    }
    if (env.META_APP_ID && env.META_APP_SECRET) {
      // O `config_id` é só do login: a publicação não usa.
      const meta = {
        appId: env.META_APP_ID,
        appSecret: env.META_APP_SECRET,
        configId: '',
        graphVersion: env.META_GRAPH_VERSION,
      };
      this.publishers.set('INSTAGRAM', new InstagramPublisher(meta));
      this.publishers.set('FACEBOOK', new FacebookPublisher(meta));
    }
    // A publicação usa só o token do perfil; o app precisa existir para haver contas conectadas.
    if (env.TIKTOK_CLIENT_KEY && env.TIKTOK_CLIENT_SECRET) {
      this.publishers.set('TIKTOK', new TikTokPublisher());
    }
    if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
      this.publishers.set('YOUTUBE', new YouTubePublisher());
    }
  }

  get(platform: SocialPlatform): SocialPublisher {
    const publisher = this.publishers.get(platform);
    if (!publisher) throw new PublisherNotConfiguredError(platform);
    return publisher;
  }
}
