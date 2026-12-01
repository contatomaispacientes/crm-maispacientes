/**
 * Destino depois do login (FND-11.4). Só aceita caminho interno: começa com uma `/` e não com
 * `//` ou `/\` (que o navegador trata como outro domínio), sem esquema nem caracteres de controle.
 * Qualquer outra coisa vira `/`, para o link de login não servir de redirecionamento aberto.
 */
export function safeRedirect(value: string | null | undefined): string {
  if (!value || !value.startsWith('/')) return '/';
  if (value.startsWith('//') || value.startsWith('/\\')) return '/';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return '/';
  try {
    const url = new URL(value, 'http://interno.invalid');
    if (url.origin !== 'http://interno.invalid') return '/';
    return url.pathname + url.search + url.hash;
  } catch {
    return '/';
  }
}

/** Link do login que volta para `path` depois de entrar. */
export function loginPath(path: string): string {
  const target = safeRedirect(path);
  return target === '/' ? '/login' : `/login?redirect=${encodeURIComponent(target)}`;
}
