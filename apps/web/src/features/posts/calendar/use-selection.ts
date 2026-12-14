import { useCallback, useMemo, useState } from 'react';

export interface Selection {
  /** Ids escolhidos, na ordem em que entraram. */
  ids: string[];
  count: number;
  has: (id: string) => boolean;
  toggle: (id: string, selected: boolean) => void;
  /** Marca (ou desmarca) todos os ids dados, sem mexer nos outros. */
  setMany: (ids: readonly string[], selected: boolean) => void;
  replace: (ids: readonly string[]) => void;
  clear: () => void;
}

const EMPTY: ReadonlySet<string> = new Set();

/**
 * Seleção da Lista (CMP-10.1). Vale entre páginas; quando `resetKey` muda (outros filtros ou
 * período), recomeça vazia, porque os posts escolhidos podem não atender mais aos filtros.
 */
export function useSelection(resetKey: string): Selection {
  const [state, setState] = useState<{ key: string; ids: ReadonlySet<string> }>({
    key: resetKey,
    ids: new Set(),
  });
  // Ajuste durante a renderização (sem efeito): troca de filtros zera a seleção.
  const stale = state.key !== resetKey;
  const current = stale ? EMPTY : state.ids;
  if (stale) setState({ key: resetKey, ids: EMPTY });

  const update = useCallback(
    (next: (ids: ReadonlySet<string>) => ReadonlySet<string>) =>
      setState((previous) => ({
        key: resetKey,
        ids: next(previous.key === resetKey ? previous.ids : EMPTY),
      })),
    [resetKey],
  );

  return useMemo<Selection>(
    () => ({
      ids: [...current],
      count: current.size,
      has: (id) => current.has(id),
      toggle: (id, selected) =>
        update((ids) => {
          const next = new Set(ids);
          if (selected) next.add(id);
          else next.delete(id);
          return next;
        }),
      setMany: (many, selected) =>
        update((ids) => {
          const next = new Set(ids);
          for (const id of many) {
            if (selected) next.add(id);
            else next.delete(id);
          }
          return next;
        }),
      replace: (many) => update(() => new Set(many)),
      clear: () => update(() => new Set()),
    }),
    [current, update],
  );
}
