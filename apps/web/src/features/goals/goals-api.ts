import {
  GOALS_MAX_MONTHS_BACK,
  type GoalsInput,
  type GoalsProgressResponse,
  type GoalsResponse,
} from '@crmsociais/shared';
import { get, put } from '@/lib/api';

const enc = encodeURIComponent;
const goals = (locationId: string) => `/locations/${enc(locationId)}/goals`;

/** Rotas das metas e dos alertas (spec 13, seção 3.4). */
export const goalsApi = {
  get: (locationId: string, signal?: AbortSignal) => get<GoalsResponse>(goals(locationId), undefined, signal),
  /** Substitui as metas inteiras e grava os alertas (MTA-01.1, MTA-03.5). */
  save: (locationId: string, body: GoalsInput) => put<GoalsResponse>(goals(locationId), body),
  /** Progresso de um mês `AAAA-MM` (MTA-02.2). */
  progress: (locationId: string, month: string, signal?: AbortSignal) =>
    get<GoalsProgressResponse>(`${goals(locationId)}/progress`, { month }, signal),
};

/** Chaves `['goals', locationId, ...]`: salvar invalida as metas e o progresso de todos os meses. */
export const goalsKeys = {
  all: (locationId: string) => ['goals', locationId] as const,
  settings: (locationId: string) => ['goals', locationId, 'settings'] as const,
  progress: (locationId: string, month: string) => ['goals', locationId, 'progress', month] as const,
};

/** Âncora da seção "Metas e alertas" em Configurações (link "Editar metas"). */
export const GOALS_SETTINGS_ANCHOR = 'metas';

const toMonth = (index: number) =>
  `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;

/** Mês do dia local `AAAA-MM-DD` e os 12 anteriores, do mais novo ao mais velho (MTA-02.2). */
export function goalMonths(today: string): string[] {
  const [year, month] = today.split('-').map(Number) as [number, number];
  const current = year * 12 + (month - 1);
  return Array.from({ length: GOALS_MAX_MONTHS_BACK + 1 }, (_, back) => toMonth(current - back));
}
