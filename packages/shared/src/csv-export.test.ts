import { describe, expect, it } from 'vitest';
import { csvCell, formatDecimalBr, toCsv } from './csv-export.js';
import { parseCsv } from './csv.js';

describe('[REL-02.2] toCsv para o Excel em pt-BR', () => {
  it('[REL-02.2] começa com BOM, separa por ; e termina cada linha com CRLF', () => {
    const csv = toCsv([
      ['Rede', 'Alcance'],
      ['Instagram', '120'],
    ]);
    expect(csv).toBe('﻿Rede;Alcance\r\nInstagram;120\r\n');
  });

  it('[REL-02.2] célula vazia fica vazia (métrica ausente não vira zero)', () => {
    expect(toCsv([['a', '', 'b']])).toBe('﻿a;;b\r\n');
  });

  it('[REL-02.2] aspas só quando preciso: separador, aspas e quebra de linha', () => {
    expect(csvCell('simples, com vírgula')).toBe('simples, com vírgula');
    expect(csvCell('a;b')).toBe('"a;b"');
    expect(csvCell('disse "oi"')).toBe('"disse ""oi"""');
    expect(csvCell('linha 1\nlinha 2')).toBe('"linha 1\nlinha 2"');
  });

  it('[REL-02.2] o arquivo volta igual pela leitura RFC 4180 (acentos e quebras preservados)', () => {
    const rows = [
      ['Legenda', 'Link'],
      ['Ação; "promoção"\nsegunda linha', 'https://exemplo.com/p/1'],
    ];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });
});

describe('[REL-02.5] injeção de fórmula', () => {
  it.each(['=SOMA(A1:A2)', '+55 11 9999', '-2', '@usuario', '\tcom tab', '\rcom retorno'])(
    '[REL-02.5] %j ganha o prefixo apóstrofo',
    (value) => {
      const cell = csvCell(value);
      const unquoted = cell.startsWith('"') ? cell.slice(1, -1) : cell;
      expect(unquoted).toBe(`'${value}`);
    },
  );

  it('[REL-02.5] fórmula com separador fica entre aspas e prefixada', () => {
    expect(csvCell('=HYPERLINK("x";"y")')).toBe('"\'=HYPERLINK(""x"";""y"")"');
  });

  it('[REL-02.5] texto comum, números positivos e apóstrofo no meio não mudam', () => {
    for (const value of ['Instagram', '1234', '12,5', "d'água", 'a=b']) expect(csvCell(value)).toBe(value);
  });
});

describe('[REL-02.2] formatDecimalBr', () => {
  it('[REL-02.2] vírgula decimal, casas fixas e sem separador de milhar', () => {
    expect(formatDecimalBr(12.345, 2)).toBe('12,35');
    expect(formatDecimalBr(1234567.5, 1)).toBe('1234567,5');
    expect(formatDecimalBr(3, 2)).toBe('3,00');
    expect(formatDecimalBr(42, 0)).toBe('42');
  });

  it('[REL-02.2] ausente ou não finito → vazio', () => {
    expect(formatDecimalBr(null, 2)).toBe('');
    expect(formatDecimalBr(undefined, 2)).toBe('');
    expect(formatDecimalBr(Number.NaN, 2)).toBe('');
    expect(formatDecimalBr(Number.POSITIVE_INFINITY, 2)).toBe('');
  });
});
