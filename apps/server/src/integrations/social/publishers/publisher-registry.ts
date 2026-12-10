import { SOCIAL_PLATFORMS, type SocialPlatform } from '@crmsociais/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { Env } from '../../../config/env';
import { ENV } from '../../../config/env.module';
import { FakePublisher } from './fake.publisher';
import { PublisherNotConfiguredError, type SocialPublisher } from './social-publisher';

/**
 * Um publisher por rede. Com `NODE_ENV=test` todos são o falso: teste nenhum chama a rede
 * (AGE-NF8). Os reais entram nas tarefas de cada rede.
 */
@Injectable()
export class PublisherRegistry {
  private readonly publishers = new Map<SocialPlatform, SocialPublisher>();

  constructor(@Inject(ENV) env: Env) {
    if (env.NODE_ENV !== 'test') return;
    for (const platform of SOCIAL_PLATFORMS) this.publishers.set(platform, new FakePublisher(platform));
  }

  get(platform: SocialPlatform): SocialPublisher {
    const publisher = this.publishers.get(platform);
    if (!publisher) throw new PublisherNotConfiguredError(platform);
    return publisher;
  }
}
