/** Fuso padrão de uma sub-conta nova (FND-04.3). */
export const DEFAULT_TIMEZONE = 'America/Sao_Paulo';

let zones: ReadonlySet<string> | undefined;

/**
 * Aceita só identificadores IANA canônicos (lista do próprio runtime) e `UTC`.
 * Não usa `new Intl.DateTimeFormat(..., { timeZone })` porque ele aceita offsets
 * como "+03:00" e aliases que não queremos gravar.
 */
export function isValidIanaTimezone(value: string): boolean {
  zones ??= new Set(Intl.supportedValuesOf('timeZone'));
  return value === 'UTC' || zones.has(value);
}
