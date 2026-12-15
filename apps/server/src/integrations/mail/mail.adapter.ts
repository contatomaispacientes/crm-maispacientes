/** Anexo em memória (o relatório mensal em PDF da spec 07); nunca um caminho de arquivo ou URL. */
export interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  attachments?: MailAttachment[];
}

/**
 * Envio de e-mail. Domínio e jobs falam só com esta classe; o provedor fica atrás dela.
 * É uma classe abstrata (e não interface) para servir de token de injeção no Nest.
 */
export abstract class MailAdapter {
  abstract send(message: MailMessage): Promise<void>;
}

/**
 * Falha de envio sem nada do destinatário: o erro do SMTP costuma repetir o endereço, e a
 * mensagem do erro vai para o log e para o `failedReason` do job no Redis.
 */
export class MailDeliveryError extends Error {
  constructor(code: string, responseCode?: number) {
    super(`falha ao enviar e-mail (${code}${responseCode ? ` ${responseCode}` : ''})`);
    this.name = 'MailDeliveryError';
  }
}
