import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { SecretCipher } from '../../common/security/secret-cipher';
import { SocialModule } from '../../integrations/social/social.module';
import { StorageModule } from '../../integrations/storage/storage.module';
import { AuditService } from '../audit/audit.service';
import { HoldsService } from '../posts/holds.service';
import { MAIL_QUEUE, MailQueue } from '../users/mail-queue';
import { AccountStatusListener } from './account-status-listener';
import { GrantTokensService } from './grant-tokens.service';
import { ConnectionHealthService } from './health.service';
import { SOCIAL_AUTH_QUEUE } from './social-auth-queue';
import { SocialAuthProcessor } from './social-auth.processor';

/**
 * O que o processo worker faz pelas conexões: fotos, renovação de acesso, `NEEDS_REAUTH` e
 * avisos. Exporta `GrantTokensService`, a porta dos tokens para as specs 02 e 04, e
 * `ConnectionHealthService`, para a publicação marcar `NEEDS_REAUTH` (AGE-08.4), e a `MailQueue`
 * (uma instância só no processo), para o e-mail de falha (AGE-08.6).
 */
@Module({
  imports: [
    SocialModule,
    StorageModule,
    BullModule.registerQueue({ name: SOCIAL_AUTH_QUEUE }, { name: MAIL_QUEUE }),
  ],
  providers: [
    SocialAuthProcessor,
    GrantTokensService,
    ConnectionHealthService,
    MailQueue,
    SecretCipher,
    AuditService,
    { provide: AccountStatusListener, useClass: HoldsService },
  ],
  exports: [GrantTokensService, ConnectionHealthService, MailQueue],
})
export class SocialAuthWorkerModule {}
