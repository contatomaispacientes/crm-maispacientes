import {
  IMPORT_MAX_BYTES,
  IMPORT_TEMPLATE_CSV,
  readImportCsv,
  type ReadImportCsvResult,
} from '@crmsociais/shared';

/**
 * Texto do arquivo: UTF-8 estrito e, se não for UTF-8 válido, Windows-1252 (o "CSV" do Excel em
 * pt-BR), que decodifica qualquer sequência de bytes (LOP-04.1).
 */
export function decodeCsvBytes(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

/** Lê o arquivo escolhido até as linhas cruas, com as recusas do arquivo inteiro (LOP-04.1, LOP-04.3). */
export async function readImportFile(file: File): Promise<ReadImportCsvResult> {
  if (file.size > IMPORT_MAX_BYTES) return { ok: false, message: 'O arquivo pode ter no máximo 1 MB' };
  let text: string;
  try {
    text = await decodeCsvBytes(await file.arrayBuffer());
  } catch {
    return { ok: false, message: 'Não foi possível ler o arquivo' };
  }
  return readImportCsv(text);
}

export const TEMPLATE_FILE_NAME = 'modelo-importacao.csv';

/**
 * "Baixar modelo" (LOP-04.7). Vai com BOM para o Excel abrir os acentos certos; a leitura tira o
 * BOM.
 */
export function downloadImportTemplate(): void {
  const blob = new Blob(['﻿', IMPORT_TEMPLATE_CSV], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = TEMPLATE_FILE_NAME;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
