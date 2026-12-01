import { useCallback } from 'react';
import { useSearchParams } from 'react-router';

/**
 * Página, busca, filtros e ordenação ficam na URL (design, Front): recarregar, voltar e copiar o
 * link mantêm a lista como estava. Valor vazio ou igual ao padrão sai da URL. Mudar qualquer
 * filtro volta para a primeira página.
 */
export function useListParams() {
  const [params, setParams] = useSearchParams();

  const update = useCallback(
    (patch: Record<string, string | undefined>, defaults: Record<string, string> = {}) => {
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          for (const [key, value] of Object.entries(patch)) {
            if (value === undefined || value === '' || value === defaults[key]) next.delete(key);
            else next.set(key, value);
          }
          if (!('pagina' in patch)) next.delete('pagina');
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const page = Math.max(1, Number.parseInt(params.get('pagina') ?? '', 10) || 1);
  return { params, update, page };
}

/** Só aceita valores da lista fechada; o resto da URL (editada à mão) cai no padrão. */
export function pick<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  return allowed.find((item) => item === value) ?? fallback;
}
