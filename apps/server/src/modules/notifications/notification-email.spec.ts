import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from './my-notifications.service';
import { notificationEmail } from './notification-email';

const LOCATION = '0b6f6a52-6b0e-4d55-9a4a-0f5d2b1c3e4f';
const POST = '6a1d1c2e-3f4b-4c5d-8e6f-7a8b9c0d1e2f';

describe('[NOT-04.4] e-mail de uma notificação', () => {
  it('[NOT-04.4] título, sub-conta, trecho, link do destino e rodapé com Minha conta', () => {
    const mail = notificationEmail({
      to: 'pessoa@clinica.example',
      name: 'Bia',
      locationName: 'Clínica <A1>',
      kind: 'CLIENT_CHANGES_REQUESTED',
      locationId: LOCATION,
      data: { postId: POST, linkId: POST, clientName: null, excerpt: 'Trocar a <foto>' },
      appUrl: 'https://app.exemplo.com/',
    });
    expect(mail.subject).toBe('O cliente pediu ajuste num post · Clínica <A1>');
    expect(mail.text).toContain(`https://app.exemplo.com/l/${LOCATION}/posts/${POST}`);
    expect(mail.text).toContain('Trocar a <foto>');
    expect(mail.text).toContain('https://app.exemplo.com/conta');
    expect(mail.html).toContain('Clínica &lt;A1&gt;');
    expect(mail.html).toContain('Trocar a &lt;foto&gt;');
    expect(mail.html).toContain('href="https://app.exemplo.com/conta"');
  });

  it('[NOT-04.4] sem trecho quando o tipo não tem', () => {
    const mail = notificationEmail({
      to: 'pessoa@clinica.example',
      name: 'Bia',
      locationName: 'Clínica A1',
      kind: 'REPORT_FAILED',
      locationId: LOCATION,
      data: { deliveryId: POST, month: '2026-11' },
      appUrl: 'https://app.exemplo.com',
    });
    expect(mail.subject).toBe('O relatório de novembro de 2026 não foi enviado · Clínica A1');
    expect(mail.text).toContain(`https://app.exemplo.com/l/${LOCATION}/estatisticas`);
    expect(mail.html).not.toContain('<blockquote>');
  });
});

describe('[MTA-03.4] e-mail dos alertas', () => {
  it('[MTA-03.4] queda de engajamento: título, as duas taxas sem aspas e link das Estatísticas', () => {
    const mail = notificationEmail({
      to: 'pessoa@clinica.example',
      name: 'Bia',
      locationName: 'Clínica A1',
      kind: 'ENGAGEMENT_DROP',
      locationId: LOCATION,
      data: { month: '2026-11', previousRate: 4, rate: 2.5, dropPct: 37.5 },
      appUrl: 'https://app.exemplo.com',
    });
    expect(mail.subject).toBe('A taxa de engajamento caiu 38% em novembro de 2026 · Clínica A1');
    expect(mail.text).toContain('De 4% no mês anterior para 2,5%');
    expect(mail.text).not.toContain('“');
    expect(mail.html).not.toContain('<blockquote>');
    expect(mail.html).toContain('<p>De 4% no mês anterior para 2,5%</p>');
    expect(mail.text).toContain(`https://app.exemplo.com/l/${LOCATION}/estatisticas`);
  });

  it('[MTA-03.1] sem posts agendados leva ao calendário', () => {
    const mail = notificationEmail({
      to: 'pessoa@clinica.example',
      name: 'Bia',
      locationName: 'Clínica A1',
      kind: 'NO_POSTS_SCHEDULED',
      locationId: LOCATION,
      data: { days: 5 },
      appUrl: 'https://app.exemplo.com',
    });
    expect(mail.subject).toBe('Sem posts agendados para os próximos 5 dias · Clínica A1');
    expect(mail.text).toContain(`https://app.exemplo.com/l/${LOCATION}/calendario`);
  });
});

describe('[NOT-01.5] cursor da lista', () => {
  it('[NOT-01.5] ida e volta; formato estranho vira null', () => {
    const cursor = { createdAt: new Date('2026-12-15T10:00:00.123Z'), id: POST };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    expect(decodeCursor('abc')).toBeNull();
    expect(decodeCursor(Buffer.from(`2026-12-15|${POST}`).toString('base64url'))).toBeNull();
    expect(decodeCursor(Buffer.from(`2026-12-15T10:00:00.123Z|${POST}|x`).toString('base64url'))).toBeNull();
  });
});
