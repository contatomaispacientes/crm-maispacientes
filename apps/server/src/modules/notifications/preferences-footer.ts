import type { MailMessage } from '../../integrations/mail/mail.adapter';
import { escapeHtml } from '../users/invite-email';

/** "Minha conta", onde ficam as preferências de e-mail (NOT-04.1). */
export const preferencesLink = (appUrl: string) => `${appUrl.replace(/\/+$/, '')}/conta`;

/** NOT-04.4: rodapé com o link das preferências nos e-mails de aviso. */
export function withPreferencesFooter(message: MailMessage, appUrl: string): MailMessage {
  const link = preferencesLink(appUrl);
  const line = 'Para escolher quais avisos chegam por e-mail, acesse Minha conta:';
  return {
    ...message,
    text: `${message.text}\n--\n${line}\n${link}\n`,
    html: `${message.html}\n<hr>\n<p style="font-size:12px;color:#666">${escapeHtml(line)} <a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>`,
  };
}
