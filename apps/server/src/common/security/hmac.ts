import { createHmac } from 'node:crypto';

/** HMAC-SHA256 em hex: o que se guarda no lugar de e-mails e tokens. */
export function hmacHex(value: string, secret: string): string {
  return createHmac('sha256', secret).update(value).digest('hex');
}
