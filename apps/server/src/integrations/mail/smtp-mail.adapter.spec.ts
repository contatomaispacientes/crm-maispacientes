import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MailDeliveryError } from './mail.adapter';
import { SmtpMailAdapter } from './smtp-mail.adapter';

const smtp = vi.hoisted(() => ({
  sendMail: vi.fn(),
  /** Falha do SMTP sem passar pelo vi.fn (que acompanha a promessa rejeitada e acusa o erro). */
  failWith: null as Error | null,
}));
vi.mock('nodemailer', () => ({
  createTransport: () => ({
    sendMail: (mail: unknown) => (smtp.failWith ? Promise.reject(smtp.failWith) : smtp.sendMail(mail)),
    close: () => undefined,
  }),
}));
const { sendMail } = smtp;

const ENV = { SMTP_URL: 'smtp://localhost:1025', MAIL_FROM: 'CRM <nao-responda@crm.local>' };
const MESSAGE = { to: 'cliente@clinica.com', subject: 'Relatório', text: 'Olá', html: '<p>Olá</p>' };

describe('[REL-04.2] SmtpMailAdapter com anexo', () => {
  beforeEach(() => {
    smtp.failWith = null;
    sendMail.mockReset().mockResolvedValue({});
  });

  it('[REL-04.2] envia o anexo em memória com nome e tipo', async () => {
    const pdf = Buffer.from('%PDF-1.7 teste');
    await new SmtpMailAdapter(ENV).send({
      ...MESSAGE,
      attachments: [{ filename: 'relatorio-2026-11.pdf', content: pdf, contentType: 'application/pdf' }],
    });
    expect(sendMail).toHaveBeenCalledWith({
      from: ENV.MAIL_FROM,
      ...MESSAGE,
      attachments: [{ filename: 'relatorio-2026-11.pdf', content: pdf, contentType: 'application/pdf' }],
    });
  });

  it('[REL-04.2] campos extras do anexo (caminho, URL) não chegam ao nodemailer', async () => {
    const attachment = {
      filename: 'a.pdf',
      content: Buffer.from('x'),
      contentType: 'application/pdf',
      path: '/etc/passwd',
      href: 'http://exemplo.com',
    };
    await new SmtpMailAdapter(ENV).send({ ...MESSAGE, attachments: [attachment] });
    const sent = sendMail.mock.calls[0]![0] as { attachments: Record<string, unknown>[] };
    expect(Object.keys(sent.attachments[0]!).sort()).toEqual(['content', 'contentType', 'filename']);
  });

  it('[REL-04.2] sem anexo, a mensagem sai como antes', async () => {
    await new SmtpMailAdapter(ENV).send(MESSAGE);
    expect(sendMail).toHaveBeenCalledWith({ from: ENV.MAIL_FROM, ...MESSAGE });
  });

  it('[REL-04.6] falha vira MailDeliveryError sem o destinatário', async () => {
    smtp.failWith = Object.assign(new Error('550 cliente@clinica.com rejected'), {
      code: 'EENVELOPE',
      responseCode: 550,
    });
    const error = await new SmtpMailAdapter(ENV).send(MESSAGE).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(MailDeliveryError);
    expect((error as Error).message).toBe('falha ao enviar e-mail (EENVELOPE 550)');
  });
});
