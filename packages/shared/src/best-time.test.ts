import { describe, expect, it } from 'vitest';
import { bestTimeGrid, type BestTimeGridValue, DEFAULT_BEST_TIMES, pickBestSlots } from './best-time.js';

const NOW = new Date('2027-01-04T12:00:00Z');
const DAY_MS = 86_400_000;
const TZ = 'America/Sao_Paulo';

const gridWith = (cells: Array<[weekday: number, hour: number, value: number]>): BestTimeGridValue => {
  const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const [weekday, hour, value] of cells) grid[weekday - 1]![hour] = value;
  return grid;
};

describe('[LOP-01.1] grade de melhor horário', () => {
  it('[LOP-01.1] média ponderada com meia-vida de 30 dias', () => {
    const grid = bestTimeGrid(
      [
        { weekday: 1, hour: 10, rate: 0.1, publishedAt: NOW },
        { weekday: 1, hour: 10, rate: 0.4, publishedAt: new Date(NOW.getTime() - 30 * DAY_MS) },
      ],
      NOW,
    );
    // (1·0,1 + 0,5·0,4) ÷ 1,5 = 0,2; suavizada: 0,5·0,2 no centro e 0,25·0,2 nas vizinhas.
    expect(grid[0]![10]).toBeCloseTo(0.1);
    expect(grid[0]![9]).toBeCloseTo(0.05);
    expect(grid[0]![11]).toBeCloseTo(0.05);
    expect(grid[0]![12]).toBe(0);
  });

  it('[LOP-01.1] suavização atravessa a virada da semana (domingo 23h ↔ segunda 0h)', () => {
    const grid = bestTimeGrid([{ weekday: 7, hour: 23, rate: 1, publishedAt: NOW }], NOW);
    expect(grid[6]![23]).toBeCloseTo(0.5);
    expect(grid[6]![22]).toBeCloseTo(0.25);
    expect(grid[0]![0]).toBeCloseTo(0.25);
  });

  it('[LOP-01.1] grade 7 × 24, célula sem dado vale 0', () => {
    const grid = bestTimeGrid([], NOW);
    expect(grid).toHaveLength(7);
    expect(grid.every((row) => row.length === 24 && row.every((value) => value === 0))).toBe(true);
  });
});

describe('[LOP-01.2] padrão da rede', () => {
  it('[LOP-01.2] 1 nas horas citadas e 0,5 nas vizinhas', () => {
    const instagram = DEFAULT_BEST_TIMES.INSTAGRAM;
    expect(instagram[0]![12]).toBe(1);
    expect(instagram[0]![11]).toBe(0.5);
    expect(instagram[0]![19]).toBe(1);
    expect(instagram[0]![21]).toBe(0.5);
    expect(instagram[0]![3]).toBe(0);
    expect(instagram[5]![10]).toBe(1);
    expect(instagram[6]![19]).toBe(1);
    expect(instagram[6]![12]).toBe(0.5);
    expect(DEFAULT_BEST_TIMES.FACEBOOK[2]![15]).toBe(1);
    expect(DEFAULT_BEST_TIMES.FACEBOOK[6]![10]).toBe(1);
    expect(DEFAULT_BEST_TIMES.FACEBOOK[6]![9]).toBe(0.5);
    expect(DEFAULT_BEST_TIMES.TIKTOK[6]![21]).toBe(1);
    expect(DEFAULT_BEST_TIMES.YOUTUBE[3]![17]).toBe(1);
    expect(DEFAULT_BEST_TIMES.YOUTUBE[3]![16]).toBe(0.5);
  });
});

describe('[LOP-01.3] sugestão de horários', () => {
  // Segunda, 04/01/2027, 00:00 em São Paulo (UTC−3).
  const MONDAY = new Date('2027-01-04T03:00:00Z');

  it('[LOP-01.3] horas cheias com as maiores notas, no máximo uma por dia, em ordem cronológica', () => {
    const grid = gridWith([
      [1, 10, 1],
      [1, 11, 0.9],
      [2, 10, 0.5],
    ]);
    const slots = pickBestSlots([grid], [], MONDAY, TZ);
    expect(slots.map((slot) => slot.toISOString())).toEqual([
      '2027-01-04T13:00:00.000Z',
      '2027-01-05T13:00:00.000Z',
    ]);
  });

  it('[LOP-01.3] tira as horas ocupadas por posts das contas', () => {
    const grid = gridWith([
      [1, 10, 1],
      [1, 11, 0.9],
    ]);
    const slots = pickBestSlots([grid], ['2027-01-04T13:20:00Z'], MONDAY, TZ);
    expect(slots.map((slot) => slot.toISOString())).toEqual(['2027-01-04T14:00:00.000Z']);
  });

  it('[LOP-01.3] não sugere antes de `from` nem depois de 7 dias', () => {
    const grid = gridWith([
      [1, 10, 1],
      [1, 11, 0.9],
    ]);
    const from = new Date('2027-01-04T13:05:00Z');
    const slots = pickBestSlots([grid], [], from, TZ);
    expect(slots.map((slot) => slot.toISOString())).toEqual([
      '2027-01-04T14:00:00.000Z',
      '2027-01-11T13:00:00.000Z',
    ]);
    expect(slots.every((slot) => slot.getTime() <= from.getTime() + 7 * DAY_MS)).toBe(true);
  });

  it('[LOP-01.3] soma as grades normalizadas pelo máximo de cada uma', () => {
    const strong = gridWith([[1, 10, 10]]);
    const weak = gridWith([
      [2, 10, 1],
      [1, 10, 0.2],
    ]);
    // Segunda 10h: 1 + 0,2 = 1,2; terça 10h: 0 + 1 = 1.
    const [best] = pickBestSlots([strong, weak], [], MONDAY, TZ, 1);
    expect(best?.toISOString()).toBe('2027-01-04T13:00:00.000Z');
  });

  it('[LOP-01.3] sem nota positiva não há sugestão; até 3 por padrão', () => {
    expect(pickBestSlots([gridWith([])], [], MONDAY, TZ)).toEqual([]);
    expect(pickBestSlots([DEFAULT_BEST_TIMES.TIKTOK], [], MONDAY, TZ)).toHaveLength(3);
  });
});
