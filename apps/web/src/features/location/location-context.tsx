import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { Outlet, useMatch, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import type { LocationDetailDto } from '@crmsociais/shared';
import { get } from '@/lib/api';
import { ApiError } from '@/lib/http';
import { clearLastLocationId, getLastLocationId, setLastLocationId } from '@/lib/last-location';
import { ErrorState, LoadingState } from '@/components/states';
import { NotFound } from '@/components/not-found';

const LocationContext = createContext<LocationDetailDto | null>(null);

/** A sub-conta da URL: nenhuma (ou sem acesso), carregando, com erro ou pronta. */
export type LocationStatusInUrl = 'none' | 'loading' | 'error' | 'ready';
const LocationStatusContext = createContext<LocationStatusInUrl>('none');

export function useLocationStatus(): LocationStatusInUrl {
  return useContext(LocationStatusContext);
}

/** Sub-conta aberta (`/l/:locationId/...`), ou `null` nas telas da agência. */
export function useCurrentLocation(): LocationDetailDto | null {
  return useContext(LocationContext);
}

export const locationQueryKey = (id: string) => ['locations', id] as const;

function useLocationQuery(locationId: string | undefined) {
  return useQuery({
    queryKey: locationQueryKey(locationId ?? ''),
    queryFn: ({ signal }) =>
      get<LocationDetailDto>(`/locations/${encodeURIComponent(locationId ?? '')}`, undefined, signal),
    enabled: Boolean(locationId),
  });
}

/**
 * Fica acima do layout: lê a sub-conta da URL e a entrega ao trilho, ao seletor e às telas
 * (FND-11.3). Enquanto carrega, ou se não houver acesso, a sub-conta fica `null` e o status diz
 * o porquê, para o trilho nunca tratar um cliente em carregamento como "nenhum cliente".
 */
export function LocationProvider({ children }: { children: ReactNode }) {
  const locationId = useMatch('/l/:locationId/*')?.params.locationId;
  const { data, error, isError } = useLocationQuery(locationId);
  const value = locationId && data?.id === locationId ? data : null;
  const missing = error instanceof ApiError && error.status === 404;
  let status: LocationStatusInUrl = 'loading';
  if (value) status = 'ready';
  else if (!locationId || missing) status = 'none';
  else if (isError) status = 'error';
  return (
    <LocationStatusContext.Provider value={status}>
      <LocationContext.Provider value={value}>{children}</LocationContext.Provider>
    </LocationStatusContext.Provider>
  );
}

/**
 * Conteúdo de `/l/:locationId`: carregando, erro ou as telas da sub-conta. Sem acesso ou
 * inexistente, a API responde 404 `LOCATION_NOT_FOUND` e a tela é a mesma de rota inexistente:
 * não revela que a sub-conta existe (FND-06.2).
 */
export function LocationRoute() {
  const { locationId = '' } = useParams();
  const query = useLocationQuery(locationId);
  const notFound = query.error instanceof ApiError && query.error.status === 404;

  useEffect(() => {
    if (query.data) setLastLocationId(query.data.id);
    // A última sub-conta lembrada deixou de ser acessível: esquece, para o `/` não insistir nela.
    if (notFound && getLastLocationId() === locationId) clearLastLocationId();
  }, [query.data, notFound, locationId]);

  if (query.isPending) return <LoadingState rows={6} label="Carregando a sub-conta…" />;
  if (notFound) return <NotFound />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  return <Outlet />;
}

/** Só para testes de componentes que vivem dentro de uma sub-conta. */
export const LocationContextProvider = LocationContext.Provider;
