import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { SecretCipher } from '../../common/security/secret-cipher';
import { SocialModule } from '../../integrations/social/social.module';
import { StorageModule } from '../../integrations/storage/storage.module';
import { AccountsController } from './accounts.controller';
import { AccountsService } from './accounts.service';
import { ConnectInvitesController } from './connect-invites.controller';
import { ConnectInvitesService } from './connect-invites.service';
import { OAuthCallbackController } from './oauth-callback.controller';
import { OAuthFlowService } from './oauth-flow.service';
import { PublicConnectInvitesController } from './public-connect-invites.controller';
import { HoldsService } from '../posts/holds.service';
import { PostsCounter } from '../posts/posts-counter';
import { AccountStatusListener } from './account-status-listener';
import { ScheduledPostsCounter } from './scheduled-posts-counter';
import { SelectionService } from './selection.service';
import { SOCIAL_AUTH_QUEUE, SocialAuthQueue } from './social-auth-queue';
import { MAIL_QUEUE, MailQueue } from '../users/mail-queue';
import { HistoryQueue } from '../history/history-queue';
import { METRICS_QUEUE } from '../metrics/metrics-queue';

/** Conexões com as redes sociais (spec 01). */
@Module({
  imports: [
    SocialModule,
    StorageModule,
    BullModule.registerQueue({ name: SOCIAL_AUTH_QUEUE }, { name: MAIL_QUEUE }, { name: METRICS_QUEUE }),
  ],
  controllers: [
    AccountsController,
    ConnectInvitesController,
    PublicConnectInvitesController,
    OAuthCallbackController,
  ],
  providers: [
    AccountsService,
    ConnectInvitesService,
    OAuthFlowService,
    SelectionService,
    SocialAuthQueue,
    MailQueue,
    SecretCipher,
    // Spec 15 (HIS-01.3): importação automática do histórico ao conectar.
    HistoryQueue,
    // Spec 02: contagem real dos posts (AGE-09.5) e retenção na mudança de status (Regra 9).
    { provide: ScheduledPostsCounter, useClass: PostsCounter },
    { provide: AccountStatusListener, useClass: HoldsService },
  ],
  // O conector MCP (spec 14) lista as contas pelo mesmo service da tela.
  exports: [AccountsService],
})
export class ConnectionsModule {}
