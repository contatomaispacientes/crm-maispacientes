import type { MailMessage } from '../../integrations/mail/mail.adapter';

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ENTITIES[char]!);

/** O token vai no fragmento: o navegador não o envia ao servidor nem no Referer (Regra 4). */
export function inviteLink(appUrl: string, token: string): string {
  return `${appUrl.replace(/\/+$/, '')}/convite#token=${token}`;
}

export function inviteEmail(input: { to: string; name: string; link: string }): MailMessage {
  const { to, name, link } = input;
  const intro = 'Você foi convidado para a plataforma de redes sociais da Mais Pacientes.';
  const expiry = 'O link vale por 72 horas e só pode ser usado uma vez.';
  return {
    to,
    subject: 'Seu convite para a Mais Pacientes',
    text: `Olá, ${name}.\n\n${intro}\nCrie sua senha neste link:\n${link}\n\n${expiry}\n`,
    html: [
      `<p>Olá, ${escapeHtml(name)}.</p>`,
      `<p>${intro}</p>`,
      `<p><a href="${escapeHtml(link)}">Criar minha senha</a></p>`,
      `<p>Se o botão não abrir, copie este endereço:<br>${escapeHtml(link)}</p>`,
      `<p>${expiry}</p>`,
    ].join('\n'),
  };
}
