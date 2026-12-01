/** O que nunca entra em `audit_logs.data` (FND-10.3). */
const SENSITIVE_KEY = /password|token|secret|otpauth|qrdata|^code$|totpcode|^ip$|^ipaddress$/i;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/** `gabriel@dominio.com` → `g***@d***.com`. */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  return `${local[0] ?? ''}***@${domain[0] ?? ''}***${domain.slice(domain.lastIndexOf('.'))}`;
}

/**
 * Cópia segura do `data` de um registro: remove os campos sensíveis em qualquer nível e mascara
 * e-mails. É a última barreira; quem chama já não deve passar nada disso.
 */
export function redactForAudit(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(EMAIL, maskEmail);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(redactForAudit);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !SENSITIVE_KEY.test(key))
      .map(([key, field]) => [key, redactForAudit(field)]),
  );
}
