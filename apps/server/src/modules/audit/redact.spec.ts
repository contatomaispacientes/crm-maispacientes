import { describe, expect, it } from 'vitest';
import { maskEmail, redactForAudit } from './redact';

describe('[FND-10.3] redactForAudit', () => {
  it.each([
    'password',
    'passwordHash',
    'currentPassword',
    'token',
    'accessToken',
    'refreshToken',
    'challengeToken',
    'tokenHash',
    'secret',
    'totpSecret',
    'code',
    'totpCode',
    'otpauthUrl',
    'qrDataUrl',
    'ip',
    'ipAddress',
  ])('[FND-10.3] remove o campo %s em qualquer nível', (key) => {
    const input = { [key]: 'vazou', nested: { [key]: 'vazou', keep: 1 }, list: [{ [key]: 'vazou' }] };
    expect(redactForAudit(input)).toEqual({ nested: { keep: 1 }, list: [{}] });
  });

  it('[FND-10.3] preserva o que não é sensível, inclusive campos parecidos', () => {
    const input = {
      reason: 'WRONG_PASSWORD',
      errorCode: 'MEDIA_TOO_LARGE',
      before: { name: 'Clínica A', agencyRole: 'MEMBER', active: true },
      after: { name: 'Clínica B', agencyRole: 'ADMIN', active: false },
      count: 0,
      nothing: null,
    };
    expect(redactForAudit(input)).toEqual(input);
  });

  it('[FND-10.3] datas viram texto ISO', () => {
    expect(redactForAudit({ at: new Date('2026-12-01T12:00:00Z') })).toEqual({
      at: '2026-12-01T12:00:00.000Z',
    });
  });

  it('[FND-10.3] mascara e-mails em campos e no meio de textos', () => {
    expect(
      redactForAudit({
        email: 'gabriel@dominio.com',
        after: { note: 'convite para ana.lima+x@clinica.com.br enviado' },
        emails: ['b@c.org'],
      }),
    ).toEqual({
      email: 'g***@d***.com',
      after: { note: 'convite para a***@c***.br enviado' },
      emails: ['b***@c***.org'],
    });
  });

  it('[FND-10.3] maskEmail', () => {
    expect(maskEmail('gabriel@dominio.com')).toBe('g***@d***.com');
  });

  it('[FND-10.3] não altera o objeto recebido', () => {
    const input = { password: 'x', nested: { email: 'a@b.com' } };
    redactForAudit(input);
    expect(input).toEqual({ password: 'x', nested: { email: 'a@b.com' } });
  });
});
