import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * FND-NF6: contraste AA. O jsdom não calcula cor, então a conta é feita aqui, direto nos tokens
 * `oklch` de `index.css` (WCAG 2.x: 4.5:1 para texto normal, 3:1 para componentes de interface).
 */
const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
const root = css.slice(css.indexOf(':root'), css.indexOf('}', css.indexOf(':root')));

function token(name: string): [number, number, number] {
  const match = new RegExp(`--${name}:\\s*oklch\\(([^)]+)\\)`).exec(root);
  if (!match) throw new Error(`token --${name} não é um oklch em :root`);
  const [l, c, h = '0'] = match[1]!.split(/\s+/);
  return [Number(l), Number(c), Number(h)];
}

/** oklch → sRGB linear (Björn Ottosson) → luminância relativa. */
function luminance([l, c, h]: [number, number, number]): number {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ].map((v) => Math.min(1, Math.max(0, v)));
  return 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!;
}

function ratio(fg: string, bg: string): number {
  const [hi, lo] = [luminance(token(fg)), luminance(token(bg))].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const TEXT: [string, string][] = [
  ['foreground', 'background'],
  ['foreground', 'card'],
  ['foreground', 'muted'],
  ['foreground', 'secondary'],
  ['foreground', 'accent'],
  ['muted-foreground', 'background'],
  ['muted-foreground', 'card'],
  ['muted-foreground', 'muted'],
  ['primary-foreground', 'primary'],
  ['primary-foreground', 'primary-hover'],
  ['primary', 'background'],
  ['primary', 'card'],
  ['destructive-foreground', 'destructive'],
  ['destructive', 'background'],
  ['destructive', 'card'],
  ['success', 'success-soft'],
  ['warning', 'warning-soft'],
  ['success', 'card'],
  ['warning', 'card'],
  ['sidebar-foreground', 'sidebar'],
  ['sidebar-foreground', 'sidebar-hover'],
  ['sidebar-foreground', 'sidebar-active'],
  ['sidebar-muted', 'sidebar'],
  ['sidebar-muted', 'sidebar-hover'],
  ['sidebar-highlight', 'sidebar'],
  ['location-ink', 'sidebar-foreground'],
];

describe('contraste dos tokens do tema (AA)', () => {
  it.each(TEXT)('[FND-NF6] texto %s sobre %s tem 4,5:1 ou mais', (fg, bg) => {
    expect(ratio(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ['input', 'card'],
    ['input', 'background'],
    ['ring', 'background'],
    ['ring', 'card'],
    ['sidebar-highlight', 'sidebar'],
  ])('[FND-NF6] componente %s sobre %s tem 3:1 ou mais', (fg, bg) => {
    expect(ratio(fg, bg)).toBeGreaterThanOrEqual(3);
  });

  it('[FND-NF6] a conta de contraste distingue preto de branco (sanidade)', () => {
    expect(luminance([1, 0, 0])).toBeCloseTo(1, 1);
    expect(luminance([0, 0, 0])).toBeCloseTo(0, 2);
  });
});
