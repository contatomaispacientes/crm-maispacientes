/** Geração de CSV para o Excel em pt-BR (spec 07, REL-02.2 e REL-02.5). */

const BOM = '﻿';
const SEPARATOR = ';';
const LINE_END = '\r\n';

/** Começos que o Excel trata como fórmula (REL-02.5). */
const FORMULA_START = /^[=+\-@\t\r]/;
/** Precisa de aspas: separador, aspas ou quebra de linha. */
const NEEDS_QUOTES = /[;"\r\n]/;

/** Célula pronta: prefixo `'` contra fórmula e aspas quando preciso (RFC 4180). */
export function csvCell(value: string): string {
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return NEEDS_QUOTES.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/**
 * CSV que abre certo no Excel em pt-BR (REL-02.2): UTF-8 com BOM, separador `;`, linhas com CRLF.
 * Toda célula que comece com `=`, `+`, `-`, `@`, tabulação ou retorno ganha o prefixo `'` (REL-02.5),
 * por isso números negativos devem vir já formatados por quem chama sabendo disso: os valores do
 * relatório nunca são negativos.
 */
export function toCsv(rows: readonly (readonly string[])[]): string {
  return BOM + rows.map((row) => row.map(csvCell).join(SEPARATOR)).join(LINE_END) + LINE_END;
}

const decimalFormats = new Map<number, Intl.NumberFormat>();

/**
 * Número com vírgula decimal e sem separador de milhar (o Excel em pt-BR lê como número), com
 * `digits` casas fixas. `null`, `undefined` ou não finito → célula vazia (métrica ausente, REL-02.2).
 */
export function formatDecimalBr(n: number | null | undefined, digits: number): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '';
  let format = decimalFormats.get(digits);
  if (!format) {
    format = new Intl.NumberFormat('pt-BR', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
      useGrouping: false,
    });
    decimalFormats.set(digits, format);
  }
  return format.format(n);
}
