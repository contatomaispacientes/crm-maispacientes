import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { SecretCipher } from '../../common/security/secret-cipher';
import { SocialModule } from '../../integrations/social/social.module';
import { StorageModule } from '../../integrations/storage/storage.module';
import { AccountsController } from './accounts.controller';
import { AccountsService } from './accounts.service';
import { OAuthCallbackController } from './oauth-callback.controller';
import { OAuthFlowService } from './oauth-flow.service';
import { SelectionService } from './selection.service';
import { SOCIAL_AUTH_QUEUE, SocialAuthQueue } from './social-auth-queue';

/** Conexões com as redes sociais (spec 01). */
@Module({
  imports: [SocialModule, StorageModule, BullModule.registerQueue({ name: SOCIAL_AUTH_QUEUE })],
  controllers: [AccountsController, OAuthCallbackController],
  providers: [AccountsService, OAuthFlowService, SelectionService, SocialAuthQueue, SecretCipher],
})
export class ConnectionsModule {}
