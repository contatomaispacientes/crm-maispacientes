import { Module } from '@nestjs/common';
import { MailAdapter } from './mail.adapter';
import { SmtpMailAdapter } from './smtp-mail.adapter';

@Module({
  providers: [{ provide: MailAdapter, useClass: SmtpMailAdapter }],
  exports: [MailAdapter],
})
export class MailModule {}
