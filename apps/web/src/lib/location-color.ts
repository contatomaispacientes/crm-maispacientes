/**
 * Cor própria de cada sub-conta, para nunca haver dúvida de qual cliente está aberto (direção
 * "Mesa de operação"). Derivada do id, sem coluna no banco: a mesma sub-conta tem sempre a mesma
 * cor, em qualquer computador. Nenhuma usa o matiz 265, reservado ao acento.
 * Todas com L 0.72, para o texto `--location-ink` passar de 6:1.
 */
export const LOCATION_COLORS = [
  'oklch(0.72 0.13 25)',
  'oklch(0.72 0.12 70)',
  'oklch(0.72 0.12 115)',
  'oklch(0.72 0.13 150)',
  'oklch(0.72 0.11 195)',
  'oklch(0.72 0.11 235)',
  'oklch(0.72 0.13 320)',
  'oklch(0.72 0.13 355)',
] as const;

/** FNV-1a: espalha bem mesmo ids que diferem em poucos caracteres. */
function hashId(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i += 1) hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193);
  // Mistura os bits altos nos baixos antes do módulo.
  return (hash ^ (hash >>> 16)) >>> 0;
}

export function locationColor(id: string): string {
  return LOCATION_COLORS[hashId(id) % LOCATION_COLORS.length]!;
}

const IGNORED_WORDS = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'dr', 'dr.', 'dra', 'dra.']);

/**
 * Inicial da primeira e da última palavra, sem títulos nem preposições: "Clínica Exemplo A" → "CA"
 * e "Clínica Exemplo B" → "CB", para clientes de nome parecido não ficarem iguais.
 */
export function locationInitials(name: string): string {
  const all = name.trim().split(/\s+/);
  const words = all.filter((word) => !IGNORED_WORDS.has(word.toLocaleLowerCase('pt-BR')));
  const source = words.length ? words : all;
  const picked = source.length > 1 ? [source[0]!, source[source.length - 1]!] : source;
  return picked.map((word) => word.charAt(0).toLocaleUpperCase('pt-BR')).join('');
}
