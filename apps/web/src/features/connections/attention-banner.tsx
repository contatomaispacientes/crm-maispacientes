import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ArrowRight, TriangleAlert } from 'lucide-react';
import { PLATFORM_LABELS } from '@crmsociais/shared';
import { locationPath } from '@/layouts/navigation';
import { connectionsApi, connectionsKeys } from './connections-api';
import { plural } from './labels';

/** Mesmo prazo do CON-12.2: o banner reflete mudança de status em até 1 minuto. */
export const INTEGRATION_STATUS_REFRESH_MS = 60_000;

/**
 * Banner da sub-conta enquanto houver conta `NEEDS_REAUTH` ou vencendo em até 7 dias (CON-06.1).
 * Some sozinho quando a lista fica vazia (CON-06.5). Erro na consulta não mostra nada: o banner é
 * um aviso, e a tela de contas tem o próprio estado de erro.
 */
export function AttentionBanner({ locationId }: { locationId: string }) {
  const { data } = useQuery({
    queryKey: connectionsKeys.status(locationId),
    queryFn: ({ signal }) => connectionsApi.integrationStatus(locationId, signal),
    refetchInterval: INTEGRATION_STATUS_REFRESH_MS,
  });
  const items = data?.actionRequired ?? [];
  if (items.length === 0) return null;

  const [first] = items;
  const detail =
    first &&
    `${first.name} (${PLATFORM_LABELS[first.platform]}): ${
      first.kind === 'EXPIRING' && first.daysLeft !== undefined
        ? first.daysLeft === 0
          ? 'o acesso vence hoje'
          : `o acesso vence em ${plural(first.daysLeft, 'dia', 'dias')}`
        : first.reasonLabel.toLowerCase()
    }${items.length > 1 ? ` e mais ${items.length - 1}` : ''}.`;

  return (
    <section
      aria-label="Contas que precisam de atenção"
      className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-warning/25 bg-warning-soft px-4 py-3"
    >
      <TriangleAlert aria-hidden className="size-5 shrink-0 text-warning" />
      <div className="min-w-0 flex-1" role="status">
        <p className="font-semibold">
          {items.length === 1 ? '1 conta precisa de atenção' : `${items.length} contas precisam de atenção`}
        </p>
        <p className="text-foreground/80">{detail}</p>
      </div>
      <Link
        to={locationPath(locationId, 'contas')}
        className="inline-flex h-8 items-center gap-1.5 rounded-md px-1 font-medium text-warning underline-offset-4 hover:underline"
      >
        Reconectar em Contas
        <ArrowRight aria-hidden className="size-4" />
      </Link>
    </section>
  );
}
