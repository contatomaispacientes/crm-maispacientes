import { Navigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Building2 } from 'lucide-react';
import type { LocationDto, Paginated } from '@crmsociais/shared';
import { get } from '@/lib/api';
import { getLastLocationId } from '@/lib/last-location';
import { useCan } from '@/lib/permissions';
import { AGENCY_OVERVIEW_PATH, locationPath } from '@/layouts/navigation';
import { EmptyState, ErrorState, LoadingState } from '@/components/states';

/**
 * `/`: OWNER e ADMIN abrem a visão da agência (spec 07, decisão 4); o membro volta à última
 * sub-conta usada ou, sem ela, à primeira liberada (design da spec 00, Front).
 */
export function HomeRedirect() {
  const can = useCan();
  const last = getLastLocationId();
  const manages = can('LOCATIONS_MANAGE');

  const first = useQuery({
    queryKey: ['locations', 'first'],
    queryFn: ({ signal }) =>
      get<Paginated<LocationDto>>('/locations', { status: 'ACTIVE', pageSize: 1 }, signal),
    enabled: !last && !manages,
  });

  if (manages) return <Navigate to={AGENCY_OVERVIEW_PATH} replace />;
  if (last) return <Navigate to={locationPath(last)} replace />;
  if (first.isPending) return <LoadingState rows={3} />;
  if (first.isError) return <ErrorState error={first.error} onRetry={() => void first.refetch()} />;

  const location = first.data.items[0];
  if (location) return <Navigate to={locationPath(location.id)} replace />;
  return (
    <EmptyState
      headingLevel="h1"
      icon={<Building2 aria-hidden className="size-6" />}
      title="Nenhuma sub-conta liberada"
      description="Peça a um administrador da agência para dar acesso aos clientes com que você trabalha."
    />
  );
}
