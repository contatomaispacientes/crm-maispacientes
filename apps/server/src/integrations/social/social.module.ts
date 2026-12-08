import { Module } from '@nestjs/common';
import { SocialProviderRegistry } from './provider-registry';

@Module({
  providers: [SocialProviderRegistry],
  exports: [SocialProviderRegistry],
})
export class SocialModule {}
