import { authorizedFetch } from './api';
import { parse, type Query } from './http';

/** Nome do `Content-Disposition: attachment; filename="…"`, ou o padrão. */
export function fileNameOf(res: Response, fallback: string): string {
  const header = res.headers.get('Content-Disposition') ?? '';
  return /filename="([^"]+)"/.exec(header)?.[1] ?? fallback;
}

/** Entrega o Blob ao navegador como download, por um link temporário. */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  // Depois do clique: o navegador já pegou o arquivo.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * Baixa um arquivo da API com o token (a rota exige `Authorization`, então não serve um `<a href>`).
 * Em erro, lança o `ApiError` da resposta, como o `api`.
 */
export async function downloadFile(path: string, query: Query, fallbackName: string): Promise<string> {
  const res = await authorizedFetch(path, { query });
  if (!res.ok) await parse(res);
  const fileName = fileNameOf(res, fallbackName);
  saveBlob(await res.blob(), fileName);
  return fileName;
}
