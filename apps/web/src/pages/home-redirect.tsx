import { Navigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Building2 } from 'lucide-react';
import type { LocationDto, Paginated } from '@crmsociais/shared';
import { get } from '@/lib/api';
import { getLastLocationId } from '@/lib/last-location';
import { useCan } from '@/lib/permissions';
import { locationPath } from '@/layouts/navigation';
import { EmptyState, ErrorState, LoadingState } from '@/components/states';

/**
 * `/`: a última sub-conta usada; sem ela, a lista de sub-contas para quem gerencia, ou a primeira
 * sub-conta liberada para o membro (design da spec 00, Front).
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

  if (last) return <Navigate to={locationPath(last)} replace />;
  if (manages) return <Navigate to="/agencia/sub-contas" replace />;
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
