import { runInTenant } from './tenant-context';

/**
 * Todo job com dados de cliente carrega o tenant no payload (FND-06.5). `locationId` é
 * obrigatório como chave: `null` só para jobs da agência (ex.: e-mail de convite), por decisão
 * explícita de quem enfileira.
 */
export interface TenantJobData {
  agencyId: string;
  locationId: string | null;
}

/** O mínimo de uma fila BullMQ que usamos aqui (o tipo real é compatível). */
export interface TenantQueue<T> {
  add(name: string, data: T, opts?: { jobId?: string }): Promise<unknown>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function assertTenant(data: Partial<TenantJobData> | undefined): asserts data is TenantJobData {
  if (!data || typeof data.agencyId !== 'string' || !UUID.test(data.agencyId)) {
    throw new Error('job sem tenant: agencyId (uuid) é obrigatório no payload');
  }
  if (!('locationId' in data) || (data.locationId !== null && !UUID.test(String(data.locationId)))) {
    throw new Error('job sem tenant: locationId precisa ser um uuid ou null explícito');
  }
}

export async function enqueueForTenant<T extends TenantJobData>(
  queue: TenantQueue<T>,
  name: string,
  data: T,
  opts?: { jobId?: string },
): Promise<unknown> {
  assertTenant(data);
  return queue.add(name, data, opts);
}

/** Envolve o handler de um processor: abre o contexto do tenant do job antes de tocar no banco. */
export function processInTenant<T extends TenantJobData, R>(
  job: { data: T },
  handler: () => Promise<R>,
): Promise<R> {
  try {
    assertTenant(job.data);
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
  return runInTenant({ agencyId: job.data.agencyId, locationId: job.data.locationId }, handler);
}
