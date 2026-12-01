/** TOTP (RFC 6238) sobre HOTP (RFC 4226): HMAC-SHA1, 6 dígitos, passo de 30 s (FND-03). */
import { createHmac, randomBytes } from 'node:crypto';

export const TOTP_PERIOD_SECONDS = 30;
/** O nome que o app autenticador mostra. */
const ISSUER = 'Mais Pacientes';
const DIGITS = 6;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Só para segredos gerados aqui: o texto já é base32 maiúsculo, sem preenchimento. */
export function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text) {
    value = ((value << 5) | ALPHABET.indexOf(char)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Segredo novo de 20 bytes (160 bits, o tamanho do HMAC-SHA1) em base32. */
export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

/** Código HOTP de um passo, com `digits` dígitos (6 no sistema; 8 nos vetores da RFC). */
export function hotp(secret: Buffer, step: number, digits = DIGITS): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, '0');
}

export const currentStep = (now = Date.now()) => Math.floor(now / 1000 / TOTP_PERIOD_SECONDS);

/**
 * Aceita o passo atual e os vizinhos (±30 s de relógio) e recusa passo já usado (FND-03.4).
 * Devolve o passo aceito, para gravar em `totp_last_step`, ou `null`.
 */
export function verifyTotp(
  secretBase32: string,
  code: string,
  lastStep: number | null,
  now = Date.now(),
): number | null {
  const secret = base32Decode(secretBase32);
  const current = currentStep(now);
  for (const step of [current - 1, current, current + 1]) {
    if (lastStep !== null && step <= lastStep) continue;
    if (hotp(secret, step) === code) return step;
  }
  return null;
}

/** URI que o app autenticador lê pelo QR code. */
export function otpauthUrl(secretBase32: string, account: string): string {
  const label = encodeURIComponent(`${ISSUER}:${account}`);
  const params = [
    `secret=${secretBase32}`,
    // `%20`, e não `+`: alguns apps autenticadores mostram o `+` no nome.
    `issuer=${encodeURIComponent(ISSUER)}`,
    'algorithm=SHA1',
    `digits=${DIGITS}`,
    `period=${TOTP_PERIOD_SECONDS}`,
  ];
  return `otpauth://totp/${label}?${params.join('&')}`;
}
