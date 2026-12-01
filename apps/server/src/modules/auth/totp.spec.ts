import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  hotp,
  newTotpSecret,
  otpauthUrl,
  TOTP_PERIOD_SECONDS,
  verifyTotp,
} from './totp';

// RFC 6238, apêndice B (SHA1): segredo ASCII "12345678901234567890".
const RFC_SECRET = Buffer.from('12345678901234567890');
const RFC_VECTORS: Array<[number, string]> = [
  [59, '94287082'],
  [1111111109, '07081804'],
  [1111111111, '14050471'],
  [1234567890, '89005924'],
  [2000000000, '69279037'],
  [20000000000, '65353130'],
];

describe('[FND-03.1] TOTP (RFC 6238)', () => {
  it.each(RFC_VECTORS)('[FND-03.1] vetor oficial no instante %i', (time, code) => {
    const step = Math.floor(time / TOTP_PERIOD_SECONDS);
    expect(hotp(RFC_SECRET, step, 8)).toBe(code);
    expect(hotp(RFC_SECRET, step)).toBe(code.slice(2));
  });

  it('[FND-03.1] base32 ida e volta', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Decode(base32Encode(RFC_SECRET)).equals(RFC_SECRET)).toBe(true);
  });

  it('[FND-03.1] segredo novo tem 20 bytes e não se repete', () => {
    const secret = newTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(secret)).toHaveLength(20);
    expect(newTotpSecret()).not.toBe(secret);
  });

  it('[FND-03.1] a URI do QR code traz emissor, conta e os parâmetros do código', () => {
    const url = new URL(otpauthUrl('JBSWY3DPEHPK3PXP', 'ana@clinica.com'));
    expect(url.protocol).toBe('otpauth:');
    expect(decodeURIComponent(url.pathname)).toBe('/Mais Pacientes:ana@clinica.com');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      secret: 'JBSWY3DPEHPK3PXP',
      issuer: 'Mais Pacientes',
      algorithm: 'SHA1',
      digits: '6',
      period: '30',
    });
  });
});

describe('[FND-03.4] janela e reuso', () => {
  const secret = base32Encode(RFC_SECRET);
  const now = 1_111_111_111_000;
  const step = Math.floor(now / 1000 / TOTP_PERIOD_SECONDS);
  const code = (s: number) => hotp(RFC_SECRET, s);

  it.each([-1, 0, 1])('[FND-03.2] aceita o passo %i em relação ao atual e o devolve', (offset) => {
    expect(verifyTotp(secret, code(step + offset), null, now)).toBe(step + offset);
  });

  it.each([-2, 2])('[FND-03.2] recusa o passo %i, fora da janela', (offset) => {
    expect(verifyTotp(secret, code(step + offset), null, now)).toBeNull();
  });

  it('[FND-03.4] recusa o passo já usado e os anteriores a ele', () => {
    expect(verifyTotp(secret, code(step), step, now)).toBeNull();
    expect(verifyTotp(secret, code(step - 1), step, now)).toBeNull();
    expect(verifyTotp(secret, code(step + 1), step, now)).toBe(step + 1);
  });

  it.each(['abc123', '12345', '1234567', ''])('[FND-03.2] formato inválido: "%s"', (input) => {
    expect(verifyTotp(secret, input, null, now)).toBeNull();
  });
});
