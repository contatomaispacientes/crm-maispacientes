import { Module } from '@nestjs/common';
import { SecretCipher } from '../../common/security/secret-cipher';
import { PublisherRegistry } from '../../integrations/social/publishers/publisher-registry';
import { StorageModule } from '../../integrations/storage/storage.module';
import { AuditService } from '../audit/audit.service';
import { SocialAuthWorkerModule } from '../connections/social-auth-worker.module';
import { PostsDispatchModule } from './posts-dispatch.module';
import { PrepareService } from './prepare.service';
import { PublishTargetLoader } from './publish-target.loader';
import { PUBLISH_PROCESSORS } from './publish.processor';
import { PublishService } from './publish.service';

/**
 * O que o processo worker faz pelos posts nas filas `publish-<rede>` (spec 02): publicação,
 * verificação, preparação antecipada e descarte.
 */
@Module({
  imports: [SocialAuthWorkerModule, StorageModule, PostsDispatchModule],
  providers: [
    ...PUBLISH_PROCESSORS,
    PublishService,
    PrepareService,
    PublishTargetLoader,
    PublisherRegistry,
    SecretCipher,
    AuditService,
  ],
  exports: [PostsDispatchModule],
})
export class PostsWorkerModule {}
