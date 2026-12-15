import { expireSession, refreshSession, session } from '@/lib/auth';
import { parse, send, type Query } from '@/lib/http';

/** Nome do arquivo no `Content-Disposition` (`filename="..."`), se vier. */
export function fileNameFrom(disposition: string | null): string | null {
  const match = disposition?.match(/filename="([^"]+)"/);
  return match?.[1] ?? null;
}

/**
 * GET autenticado que devolve um arquivo (PDF): o link direto não leva o token, então baixa pelo
 * `fetch` e entrega um Blob. Em 401, renova a sessão uma vez, como o cliente da API. Erro da API
 * vira `ApiError`.
 */
export async function fetchFile(
  path: string,
  query?: Query,
): Promise<{ blob: Blob; fileName: string | null }> {
  const tokenUsed = session.getAccessToken();
  let res = await send(path, { query }, tokenUsed);
  if (res.status === 401) {
    const current = session.getAccessToken();
    const renewed = current && current !== tokenUsed ? true : await refreshSession();
    if (renewed) res = await send(path, { query }, session.getAccessToken());
    if (!renewed || res.status === 401) expireSession();
  }
  if (!res.ok) await parse<never>(res);
  return { blob: await res.blob(), fileName: fileNameFrom(res.headers.get('Content-Disposition')) };
}

/** Entrega o Blob ao navegador como download. */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
