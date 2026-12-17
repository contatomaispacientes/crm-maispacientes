import { describe, expect, it } from 'vitest';
import {
  DEFAULT_IMPORT_FORMAT,
  IMPORT_TEMPLATE_CSV,
  mapImportHeader,
  parseCsv,
  parseImportDateTime,
  parseImportFormat,
  readImportCsv,
  splitImportAccounts,
} from './csv.js';

describe('[LOP-04.1] leitura do CSV', () => {
  it('[LOP-04.1] separador `;` com aspas, aspas duplicadas e quebra de linha dentro de aspas', () => {
    const text = 'a;b;c\n1;"x; ""y""\nz";3\n';
    expect(parseCsv(text)).toEqual([
      ['a', 'b', 'c'],
      ['1', 'x; "y"\nz', '3'],
    ]);
  });

  it('[LOP-04.1] separador `,` detectado pelo cabeçalho', () => {
    expect(parseCsv('a,b,"c;d"\n1,2;3,4')).toEqual([
      ['a', 'b', 'c;d'],
      ['1', '2;3', '4'],
    ]);
  });

  it('[LOP-04.1] tira o BOM, aceita CRLF e ignora linhas vazias', () => {
    expect(parseCsv('﻿a;b\r\n1;2\r\n\r\n3;4')).toEqual([
      ['a', 'b'],
      ['1', '2'],
      ['3', '4'],
    ]);
  });

  it('[LOP-04.1] campos vazios são mantidos', () => {
    expect(parseCsv('a;b;c\n;;\n"";x;')).toEqual([
      ['a', 'b', 'c'],
      ['', '', ''],
      ['', 'x', ''],
    ]);
  });

  it('[LOP-04.3] aspas sem fechar recusam o arquivo', () => {
    expect(readImportCsv('data;hora;contas;legenda\n01/02/2027;09:00;x;"sem fim')).toEqual({
      ok: false,
      message: 'Não foi possível ler o arquivo: O arquivo tem aspas sem fechar',
    });
  });
});

describe('[LOP-04.1] cabeçalho', () => {
  it('[LOP-04.1] sem diferenciar maiúsculas nem acentos, com sinônimos', () => {
    const { columns, missing } = mapImportHeader([
      'DATA',
      'Horário',
      'Conta',
      'Texto',
      'Primeiro comentário',
      'Formato',
      'outra',
    ]);
    expect(columns).toEqual({ date: 0, time: 1, accounts: 2, caption: 3, firstComment: 4, format: 5 });
    expect(missing).toEqual([]);
    expect(mapImportHeader(['date', 'time', 'accounts', 'caption', 'first_comment']).missing).toEqual([]);
  });

  it('[LOP-04.3] coluna obrigatória faltando', () => {
    expect(mapImportHeader(['data', 'legenda']).missing).toEqual(['time', 'accounts']);
    expect(readImportCsv('data;legenda\n01/02/2027;oi')).toEqual({
      ok: false,
      message: 'Faltam colunas obrigatórias: hora, contas',
    });
  });

  it('[LOP-04.3] mais de 500 linhas ou nenhuma linha de dados', () => {
    const header = 'data;hora;contas;legenda\n';
    const rows = '01/02/2027;09:00;x;oi\n'.repeat(501);
    expect(readImportCsv(header + rows).ok).toBe(false);
    expect(readImportCsv(header).ok).toBe(false);
    expect(readImportCsv('').ok).toBe(false);
  });

  it('[LOP-04.1] linhas cruas com número da linha e colunas opcionais vazias', () => {
    expect(readImportCsv('contas;data;hora;legenda\r\n@clinica|Outra; 01/02/2027 ;09:00;Olá\r\n')).toEqual({
      ok: true,
      rows: [
        {
          line: 2,
          date: '01/02/2027',
          time: '09:00',
          accounts: '@clinica|Outra',
          caption: 'Olá',
          firstComment: '',
          format: '',
          category: '',
          tags: '',
        },
      ],
    });
  });

  it('[LOP-04.7] o modelo tem o cabeçalho e uma linha de exemplo válida', () => {
    const result = readImportCsv(IMPORT_TEMPLATE_CSV);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.rows).toHaveLength(1);
    expect(
      IMPORT_TEMPLATE_CSV.startsWith('data;hora;contas;legenda;primeiro_comentario;formato;categoria;tags'),
    ).toBe(true);
  });
});

describe('[LOP-04.2] campos da linha', () => {
  it('[LOP-04.2] formato pt-BR → PostFormat; vazio usa o padrão da rede', () => {
    expect(parseImportFormat('Foto')).toBe('PHOTO');
    expect(parseImportFormat('carrossel')).toBe('CAROUSEL');
    expect(parseImportFormat('Vídeo')).toBe('VIDEO');
    expect(parseImportFormat(' ')).toBeNull();
    expect(parseImportFormat('story')).toBeUndefined();
    expect(DEFAULT_IMPORT_FORMAT).toEqual({
      FACEBOOK: 'TEXT',
      INSTAGRAM: 'PHOTO',
      TIKTOK: 'VIDEO',
      YOUTUBE: 'VIDEO',
    });
  });

  it('[LOP-04.2] contas separadas por `|`, sem @', () => {
    expect(splitImportAccounts(' @clinica | Dra. Ana || ')).toEqual(['clinica', 'Dra. Ana']);
  });

  it('[LOP-04.2] data DD/MM/AAAA e hora HH:MM que existem', () => {
    expect(parseImportDateTime('05/01/2027', '9:05')).toEqual({
      year: 2027,
      month: 1,
      day: 5,
      hour: 9,
      minute: 5,
    });
    expect(parseImportDateTime('31/02/2027', '09:00')).toBeNull();
    expect(parseImportDateTime('2027-01-05', '09:00')).toBeNull();
    expect(parseImportDateTime('05/01/2027', '24:00')).toBeNull();
  });
});
