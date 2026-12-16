import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { SecretCipher } from '../../common/security/secret-cipher';
import { PublisherRegistry } from '../../integrations/social/publishers/publisher-registry';
import { MailModule } from '../../integrations/mail/mail.module';
import { StorageModule } from '../../integrations/storage/storage.module';
import { AuditService } from '../audit/audit.service';
import { SocialAuthWorkerModule } from '../connections/social-auth-worker.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { RecipientsService } from '../users/recipients.service';
import { ApprovalHeldNotifier } from './approval-held-notifier';
import { CommentService } from './comment.service';
import { ApiPostDispatcher, PostDispatcher } from './post-dispatcher';
import { PostFailedMailer, PostFailedNotifier } from './post-failed-mail';
import { PostsDispatchModule } from './posts-dispatch.module';
import { PostsService } from './posts.service';
import { PrepareService } from './prepare.service';
import { PublishRateLimiter } from './publish-limits';
import { PublishTargetLoader } from './publish-target.loader';
import { PUBLISH_PROCESSORS } from './publish.processor';
import { PublishService } from './publish.service';
import { SERIES_QUEUE } from './series-queue';
import { SeriesProcessor } from './series.processor';
import { SeriesService } from './series.service';

/**
 * O que o processo worker faz pelos posts nas filas `publish-<rede>` (spec 02): publicação,
 * verificação, preparação antecipada, descarte, o primeiro comentário (spec 03) e o aviso de falha (Regra 10; com o Redis fora,
 * o aviso sai daqui mesmo, sem passar pela fila `mail`). E a fila `series` (spec 06): materializa as
 * ocorrências das séries pelo mesmo `PostsService` da api; o despacho imediato do que vence em até
 * 10 min usa o mesmo `kick` da api, no contexto do tenant do job.
 */
@Module({
  imports: [
    SocialAuthWorkerModule,
    StorageModule,
    MailModule,
    PostsDispatchModule,
    NotificationsModule,
    BullModule.registerQueue({ name: SERIES_QUEUE }),
  ],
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
    ApprovalHeldNotifier,
    PostsService,
    SeriesService,
    SeriesProcessor,
    { provide: PostDispatcher, useClass: ApiPostDispatcher },
  ],
  // As filas evergreen (spec 11) criam e agendam os posts pelo mesmo service.
  exports: [PostsDispatchModule, PostsService],
})
export class PostsWorkerModule {}
