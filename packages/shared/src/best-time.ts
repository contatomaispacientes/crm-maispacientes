/** Melhor horário para publicar (spec 06, LOP-01): funções puras usadas pela api. */
import { zonedParts } from './date.js';
import type { SocialPlatform } from './social.js';

/** Janela do histórico, em dias (LOP-01.1). */
export const BEST_TIME_WINDOW_DAYS = 90;
/** Meia-vida do peso de um post, em dias (LOP-01.1). */
export const BEST_TIME_HALF_LIFE_DAYS = 30;
/** Mínimo de posts com alcance para usar o histórico; abaixo, o padrão da rede (LOP-01.2). */
export const BEST_TIME_MIN_POSTS = 20;
/** Até quantos dias à frente as sugestões vão (LOP-01.3). */
export const BEST_TIME_HORIZON_DAYS = 7;
/** A primeira sugestão possível fica este tanto de minutos depois de agora (LOP-01.3). */
export const BEST_TIME_LEAD_MINUTES = 15;
/** Quantas sugestões o modal mostra (LOP-01.3). */
export const BEST_TIME_SLOTS = 3;

/** Nota de cada hora: `grid[weekday - 1][hour]`, com `weekday` ISO (1 = segunda, 7 = domingo). */
export type BestTimeGridValue = number[][];

/** Um destino publicado, já no fuso da sub-conta. */
export interface BestTimeSample {
  /** ISO: 1 = segunda … 7 = domingo. */
  weekday: number;
  /** 0 a 23. */
  hour: number;
  /** Taxa de engajamento (fração): `engagementRateOf(engagementOf(m), engagementBaseOf(m.reach, m.views))` de `metrics.ts`. */
  rate: number;
  publishedAt: Date | string | number;
}

const DAY_MS = 86_400_000;
const WEEK_HOURS = 7 * 24;

const toMs = (value: Date | string | number) =>
  typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : value.getTime();

const emptyGrid = (): BestTimeGridValue => Array.from({ length: 7 }, () => Array<number>(24).fill(0));

/** ISO 1–7 a partir do `weekday` 0–6 (domingo = 0) de `zonedParts`. */
export const isoWeekdayFromJs = (weekday: number) => (weekday === 0 ? 7 : weekday);

/**
 * Grade 7 × 24 da conta (LOP-01.1): média ponderada da taxa por célula, peso `0,5 ^ (idade / 30 d)`,
 * suavizada com as horas vizinhas `0,25·(h−1) + 0,5·h + 0,25·(h+1)` em volta da semana inteira
 * (domingo 23h é vizinho de segunda 0h). Célula sem dado vale 0 antes da suavização.
 */
export function bestTimeGrid(samples: readonly BestTimeSample[], now: Date | number): BestTimeGridValue {
  const nowMs = typeof now === 'number' ? now : now.getTime();
  const weighted = Array<number>(WEEK_HOURS).fill(0);
  const weights = Array<number>(WEEK_HOURS).fill(0);
  for (const sample of samples) {
    if (sample.weekday < 1 || sample.weekday > 7 || sample.hour < 0 || sample.hour > 23) continue;
    if (!Number.isFinite(sample.rate)) continue;
    const ageDays = Math.max(0, (nowMs - toMs(sample.publishedAt)) / DAY_MS);
    const weight = 0.5 ** (ageDays / BEST_TIME_HALF_LIFE_DAYS);
    const index = (sample.weekday - 1) * 24 + sample.hour;
    weighted[index]! += weight * sample.rate;
    weights[index]! += weight;
  }
  const raw = weighted.map((value, index) => (weights[index]! > 0 ? value / weights[index]! : 0));
  const grid = emptyGrid();
  for (let index = 0; index < WEEK_HOURS; index += 1) {
    const before = raw[(index - 1 + WEEK_HOURS) % WEEK_HOURS]!;
    const after = raw[(index + 1) % WEEK_HOURS]!;
    grid[Math.floor(index / 24)]![index % 24] = 0.25 * before + 0.5 * raw[index]! + 0.25 * after;
  }
  return grid;
}

/** Monta a grade padrão: 1 nas horas citadas e 0,5 nas vizinhas do mesmo dia. */
function defaultGrid(weekdayHours: readonly number[], weekendHours: readonly number[]): BestTimeGridValue {
  const grid = emptyGrid();
  for (let day = 0; day < 7; day += 1) {
    const hours = day < 5 ? weekdayHours : weekendHours;
    for (const hour of hours) {
      for (const neighbor of [hour - 1, hour + 1]) {
        if (neighbor >= 0 && neighbor <= 23 && grid[day]![neighbor]! < 0.5) grid[day]![neighbor] = 0.5;
      }
    }
    for (const hour of hours) grid[day]![hour] = 1;
  }
  return grid;
}

/**
 * Padrão interno de cada rede (LOP-01.2), não é benchmark: vale para a conta com menos de
 * `BEST_TIME_MIN_POSTS` posts com alcance, ou sem coleta de métricas (TikTok e YouTube).
 */
export const DEFAULT_BEST_TIMES: Readonly<Record<SocialPlatform, BestTimeGridValue>> = Object.freeze({
  INSTAGRAM: defaultGrid([12, 18, 19, 20], [10, 11, 19]),
  FACEBOOK: defaultGrid([9, 12, 15], [10]),
  TIKTOK: defaultGrid([18, 19, 20, 21], [18, 19, 20, 21]),
  YOUTUBE: defaultGrid([17, 18, 19, 20], [17, 18, 19, 20]),
});

const hourKey = (instant: number, timeZone: string) => {
  const parts = zonedParts(instant, timeZone);
  return `${parts.year}-${parts.month}-${parts.day}-${parts.hour}`;
};

/**
 * Até `count` horas cheias (no fuso) de `from` a `from + 7 dias` com a maior soma das grades
 * normalizadas (cada uma dividida pelo seu máximo), LOP-01.3. Tira as horas com algum instante
 * de `busy` (agendado ou publicado de uma das contas) e as de nota 0; no máximo uma por dia local;
 * no empate, a mais cedo. Devolve em ordem cronológica.
 */
export function pickBestSlots(
  grids: readonly BestTimeGridValue[],
  busy: readonly (Date | string | number)[],
  from: Date | number,
  timeZone: string,
  count: number = BEST_TIME_SLOTS,
): Date[] {
  const normalized = grids.map((grid) => {
    const max = Math.max(0, ...grid.flat());
    return max > 0 ? grid.map((row) => row.map((value) => value / max)) : null;
  });
  const busyHours = new Set(busy.map((instant) => hourKey(toMs(instant), timeZone)));
  const fromMs = typeof from === 'number' ? from : from.getTime();
  const endMs = fromMs + BEST_TIME_HORIZON_DAYS * DAY_MS;

  // Passo de 15 min: acha as horas cheias locais também em fusos com deslocamento de :30 ou :45.
  const STEP = 15 * 60 * 1000;
  const candidates: { at: number; score: number; day: string }[] = [];
  for (let at = Math.ceil(fromMs / STEP) * STEP; at <= endMs; at += STEP) {
    const parts = zonedParts(at, timeZone);
    if (parts.minute !== 0) continue;
    if (busyHours.has(`${parts.year}-${parts.month}-${parts.day}-${parts.hour}`)) continue;
    const weekday = isoWeekdayFromJs(parts.weekday);
    let score = 0;
    for (const grid of normalized) score += grid?.[weekday - 1]?.[parts.hour] ?? 0;
    if (score <= 0) continue;
    // Arredonda: notas iguais na prática (diferença de ponto flutuante) desempatam pela mais cedo.
    candidates.push({
      at,
      score: Math.round(score * 1e9) / 1e9,
      day: `${parts.year}-${parts.month}-${parts.day}`,
    });
  }
  candidates.sort((a, b) => b.score - a.score || a.at - b.at);

  const days = new Set<string>();
  const chosen: number[] = [];
  for (const candidate of candidates) {
    if (chosen.length >= count) break;
    if (days.has(candidate.day)) continue;
    days.add(candidate.day);
    chosen.push(candidate.at);
  }
  return chosen.sort((a, b) => a - b).map((at) => new Date(at));
}
