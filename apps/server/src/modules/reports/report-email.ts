import type { MailMessage } from '../../integrations/mail/mail.adapter';
import { escapeHtml } from '../users/invite-email';
import { formatCount, formatKpi, type MonthlyReportData, monthLabel } from './monthly-report.pdf';

/**
 * E-mail do relatório mensal (seção 3.6): assunto "Relatório de <mês> — <sub-conta>", corpo curto em
 * pt-BR com os três KPIs principais e o PDF anexado. Um por destino (os destinos não se veem).
 */
export function monthlyReportEmail(
  to: string,
  data: MonthlyReportData,
  pdf: Buffer,
  fileName: string,
): MailMessage {
  const month = monthLabel(data.month);
  const lines = [
    `Publicações: ${formatCount(data.kpis.posts.value)}`,
    `Alcance: ${formatKpi('reach', data.kpis.reach.value)}`,
    `Engajamento: ${formatKpi('engagement', data.kpis.engagement.value)}`,
  ];
  const intro = `Segue o relatório de ${month} das redes sociais de ${data.locationName}.`;
  return {
    to,
    subject: `Relatório de ${month} — ${data.locationName}`,
    text: [
      'Olá,',
      '',
      intro,
      '',
      ...lines,
      '',
      'O relatório completo está no PDF anexo.',
      '',
      data.agencyName,
      '',
    ].join('\n'),
    html: [
      '<p>Olá,</p>',
      `<p>${escapeHtml(intro)}</p>`,
      `<ul>${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>`,
      '<p>O relatório completo está no PDF anexo.</p>',
      `<p>${escapeHtml(data.agencyName)}</p>`,
    ].join('\n'),
    attachments: [{ filename: fileName, content: pdf, contentType: 'application/pdf' }],
  };
}
