/**
 * Forma de busca de um texto (CMP-03.2): minúsculas e sem acentos. A mesma função grava
 * `posts.search_text` e normaliza o termo digitado.
 */
export function normalizeSearch(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}
