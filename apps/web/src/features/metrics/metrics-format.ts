/** Formatos das estatísticas (pt-BR). Nulo é "sem dado" e aparece como "—", nunca zero. */
export const NO_VALUE = '—';

const integer = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const percent = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const compact = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });

export const formatCount = (value: number | null | undefined) =>
  value === null || value === undefined ? NO_VALUE : integer.format(value);

/** Taxa em fração (0,042) → "4,2%". */
export const formatRate = (value: number | null | undefined) =>
  value === null || value === undefined ? NO_VALUE : `${percent.format(value * 100)}%`;

/** Variação % → "+12,3%" / "−4,0%"; sem base → "—" (MET-04.3). */
export function formatDelta(value: number | null): string {
  if (value === null) return NO_VALUE;
  const text = `${percent.format(Math.abs(value))}%`;
  if (value > 0) return `+${text}`;
  if (value < 0) return `−${text}`;
  return text;
}

/** Diferença com sinal: "+12" / "−3" / "0". */
export function formatSigned(value: number | null): string {
  if (value === null) return NO_VALUE;
  if (value > 0) return `+${integer.format(value)}`;
  if (value < 0) return `−${integer.format(Math.abs(value))}`;
  return '0';
}

export const formatCompact = (value: number) => compact.format(value);

/** "Atualizado há X min" (MET-03.1). */
export function updatedAgo(iso: string | null, now: number): string {
  if (iso === null) return 'Ainda sem sincronização';
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return 'Atualizado agora';
  if (minutes < 60) return `Atualizado há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Atualizado há ${hours} h`;
  const days = Math.floor(hours / 24);
  return `Atualizado há ${days} ${days === 1 ? 'dia' : 'dias'}`;
}

/** `AAAA-MM-DD` → `dd/mm`. */
export function shortDate(date: string): string {
  const [, month, day] = date.split('-');
  return `${day}/${month}`;
}
