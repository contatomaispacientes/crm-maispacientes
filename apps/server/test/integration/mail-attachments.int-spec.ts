/** Anexo do relatório mensal (spec 07, seção 3.6) chega pelo SMTP de verdade (Mailpit). */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { SmtpMailAdapter } from '../../src/integrations/mail/smtp-mail.adapter';

const adapter = new SmtpMailAdapter({
  SMTP_URL: inject('smtpUrl'),
  MAIL_FROM: 'CRM <nao-responda@crm.local>',
});

afterAll(() => adapter.onModuleDestroy());

interface MailpitMessage {
  Subject: string;
  Attachments: { FileName: string; ContentType: string; Size: number; PartID: string }[];
}

async function messageTo(email: string): Promise<MailpitMessage & { ID: string }> {
  const base = inject('mailpitUrl');
  let id = '';
  await expect
    .poll(
      async () => {
        const search = (await (
          await fetch(`${base}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)
        ).json()) as { messages: { ID: string }[] };
        id = search.messages[0]?.ID ?? '';
        return id;
      },
      { timeout: 15_000 },
    )
    .not.toBe('');
  return { ID: id, ...((await (await fetch(`${base}/api/v1/message/${id}`)).json()) as MailpitMessage) };
}

describe('[REL-04.2] e-mail com PDF anexado', () => {
  it('[REL-04.2] o anexo chega com nome, tipo e bytes intactos', async () => {
    const to = `cliente-${randomUUID()}@teste.local`;
    const pdf = Buffer.from('%PDF-1.7\n% relatório de teste ção\n%%EOF\n', 'utf8');
    await adapter.send({
      to,
      subject: 'Relatório de novembro de 2026 — Clínica',
      text: 'Segue o relatório em anexo.',
      html: '<p>Segue o relatório em anexo.</p>',
      attachments: [
        { filename: 'relatorio-clinica-2026-11.pdf', content: pdf, contentType: 'application/pdf' },
      ],
    });

    const message = await messageTo(to);
    expect(message.Subject).toBe('Relatório de novembro de 2026 — Clínica');
    expect(message.Attachments).toHaveLength(1);
    const [attachment] = message.Attachments;
    expect(attachment).toMatchObject({
      FileName: 'relatorio-clinica-2026-11.pdf',
      ContentType: 'application/pdf',
    });
    const raw = await fetch(
      `${inject('mailpitUrl')}/api/v1/message/${message.ID}/part/${attachment!.PartID}`,
    );
    expect(Buffer.from(await raw.arrayBuffer()).equals(pdf)).toBe(true);
  });
});
