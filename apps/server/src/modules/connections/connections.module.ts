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
import { NoScheduledPostsCounter, ScheduledPostsCounter } from './scheduled-posts-counter';
import { SelectionService } from './selection.service';
import { SOCIAL_AUTH_QUEUE, SocialAuthQueue } from './social-auth-queue';
import { MAIL_QUEUE, MailQueue } from '../users/mail-queue';

/** Conexões com as redes sociais (spec 01). */
@Module({
  imports: [
    SocialModule,
    StorageModule,
    BullModule.registerQueue({ name: SOCIAL_AUTH_QUEUE }, { name: MAIL_QUEUE }),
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
    // A spec 02 troca pela contagem real dos posts agendados (CON-08.1).
    { provide: ScheduledPostsCounter, useClass: NoScheduledPostsCounter },
  ],
})
export class ConnectionsModule {}
