import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { createTransport } from 'nodemailer';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import { MailAdapter, MailDeliveryError, type MailMessage } from './mail.adapter';

const TIMEOUT_MS = 15_000;

/** SMTP por Nodemailer: Hostinger em produção, Mailpit em dev e nos testes. */
@Injectable()
export class SmtpMailAdapter extends MailAdapter implements OnModuleDestroy {
  private readonly transport;

  constructor(@Inject(ENV) private readonly env: Pick<Env, 'SMTP_URL' | 'MAIL_FROM'>) {
    super();
    this.transport = createTransport({
      url: env.SMTP_URL,
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
      socketTimeout: TIMEOUT_MS,
      // O conteúdo nunca manda o servidor ler um arquivo ou buscar uma URL.
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }

  async send(message: MailMessage): Promise<void> {
    try {
      const { attachments, ...rest } = message;
      await this.transport.sendMail({
        from: this.env.MAIL_FROM,
        ...rest,
        // Só os campos conhecidos: o conteúdo é sempre o Buffer em memória (disableFileAccess).
        ...(attachments?.length
          ? {
              attachments: attachments.map(({ filename, content, contentType }) => ({
                filename,
                content,
                contentType,
              })),
            }
          : {}),
      });
    } catch (error) {
      const { code, responseCode } = error as { code?: string; responseCode?: number };
      throw new MailDeliveryError(code ?? 'DESCONHECIDO', responseCode);
    }
  }

  onModuleDestroy() {
    this.transport.close();
  }
}
