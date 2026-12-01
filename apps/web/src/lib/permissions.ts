import { useCallback } from 'react';
import { can, type Permission } from '@crmsociais/shared';
import { useSession } from './auth';
import { useCurrentLocation } from '@/features/location/location-context';

/**
 * `can()` do shared aplicado a quem está logado (FND-11.5). Dentro de uma sub-conta, usa o papel
 * efetivo devolvido pela API (`myRole`); fora dela, permissões de sub-conta dão `false`.
 * A API recusa do mesmo jeito: isto só esconde o que a pessoa não pode usar.
 */
export function useCan(): (permission: Permission) => boolean {
  const { user } = useSession();
  const location = useCurrentLocation();
  const agencyRole = user?.agencyRole;
  const locationRole = location?.myRole ?? null;
  return useCallback(
    (permission: Permission) => (agencyRole ? can({ agencyRole, locationRole }, permission) : false),
    [agencyRole, locationRole],
  );
}
