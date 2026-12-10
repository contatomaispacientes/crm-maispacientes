import { Module } from '@nestjs/common';
import { SecretCipher } from '../../common/security/secret-cipher';
import { PublisherRegistry } from '../../integrations/social/publishers/publisher-registry';
import { StorageModule } from '../../integrations/storage/storage.module';
import { AuditService } from '../audit/audit.service';
import { SocialAuthWorkerModule } from '../connections/social-auth-worker.module';
import { PostsDispatchModule } from './posts-dispatch.module';
import { PUBLISH_PROCESSORS } from './publish.processor';
import { PublishService } from './publish.service';

/** O que o processo worker faz pelos posts: a publicação nas filas `publish-<rede>` (spec 02). */
@Module({
  imports: [SocialAuthWorkerModule, StorageModule, PostsDispatchModule],
  providers: [...PUBLISH_PROCESSORS, PublishService, PublisherRegistry, SecretCipher, AuditService],
  exports: [PostsDispatchModule],
})
export class PostsWorkerModule {}
