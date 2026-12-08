import { Module } from '@nestjs/common';
import { SecretCipher } from '../../common/security/secret-cipher';
import { SocialModule } from '../../integrations/social/social.module';
import { StorageModule } from '../../integrations/storage/storage.module';
import { AccountsController } from './accounts.controller';
import { OAuthCallbackController } from './oauth-callback.controller';
import { OAuthFlowService } from './oauth-flow.service';

/** Conexões com as redes sociais (spec 01). */
@Module({
  imports: [SocialModule, StorageModule],
  controllers: [AccountsController, OAuthCallbackController],
  providers: [OAuthFlowService, SecretCipher],
})
export class ConnectionsModule {}
