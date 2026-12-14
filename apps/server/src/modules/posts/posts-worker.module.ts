import { Module } from '@nestjs/common';
import { SecretCipher } from '../../common/security/secret-cipher';
import { PublisherRegistry } from '../../integrations/social/publishers/publisher-registry';
import { MailModule } from '../../integrations/mail/mail.module';
import { StorageModule } from '../../integrations/storage/storage.module';
import { AuditService } from '../audit/audit.service';
import { SocialAuthWorkerModule } from '../connections/social-auth-worker.module';
import { RecipientsService } from '../users/recipients.service';
import { CommentService } from './comment.service';
import { PostFailedMailer, PostFailedNotifier } from './post-failed-mail';
import { PostsDispatchModule } from './posts-dispatch.module';
import { PrepareService } from './prepare.service';
import { PublishRateLimiter } from './publish-limits';
import { PublishTargetLoader } from './publish-target.loader';
import { PUBLISH_PROCESSORS } from './publish.processor';
import { PublishService } from './publish.service';

/**
 * O que o processo worker faz pelos posts nas filas `publish-<rede>` (spec 02): publicação,
 * verificação, preparação antecipada, descarte, o primeiro comentário (spec 03) e o aviso de falha (Regra 10; com o Redis fora,
 * o aviso sai daqui mesmo, sem passar pela fila `mail`).
 */
@Module({
  imports: [SocialAuthWorkerModule, StorageModule, MailModule, PostsDispatchModule],
  providers: [
    ...PUBLISH_PROCESSORS,
    PublishService,
    CommentService,
    PrepareService,
    PublishTargetLoader,
    PublishRateLimiter,
    PublisherRegistry,
    SecretCipher,
    AuditService,
    RecipientsService,
    PostFailedMailer,
    PostFailedNotifier,
  ],
  exports: [PostsDispatchModule],
})
export class PostsWorkerModule {}
