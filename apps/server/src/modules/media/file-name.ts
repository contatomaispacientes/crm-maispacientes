/**
 * O nome original só é exibido (a chave do storage é gerada no servidor). Sai o caminho e saem os
 * caracteres de controle e de formatação, como os de inversão de texto que disfarçam a extensão.
 */
export function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).at(-1) ?? '';
  const clean = base.replace(/\p{C}/gu, '').trim();
  return clean === '' || /^\.+$/.test(clean) ? 'arquivo' : clean;
}
