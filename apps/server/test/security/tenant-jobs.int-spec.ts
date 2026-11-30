import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { enqueueForTenant, processInTenant, type TenantJobData } from '../../src/common/tenant/tenant-jobs';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { AppPrismaService } from '../../src/prisma/app-prisma.service';
import { seedTenants, superClient, type TenantFixture } from '../db';

let app: AppPrismaService;
let su: PrismaClient;
let t: TenantFixture;

/** Fila falsa com a mesma assinatura de `add` do BullMQ: guarda o que foi enfileirado. */
function fakeQueue<T>() {
  const added: { name: string; data: T; opts?: { jobId?: string } }[] = [];
  return {
    added,
    add: async (name: string, data: T, opts?: { jobId?: string }) => {
      added.push({ name, data, opts });
      return { id: opts?.jobId ?? String(added.length) };
    },
  };
}

beforeAll(async () => {
  su = superClient();
  t = await seedTenants(su);
  app = new AppPrismaService({ DATABASE_URL: inject('databaseUrl') });
});

afterAll(async () => {
  await app.onModuleDestroy();
  await su.$disconnect();
});

type CountJob = TenantJobData & { kind: 'count-assets' };

describe('[FND-06.5] jobs carregam o tenant e rodam isolados', () => {
  it('[FND-06.5] enfileirar exige agencyId; locationId é explícito (sub-conta ou null para jobs da agência)', async () => {
    const queue = fakeQueue<CountJob>();
    await enqueueForTenant(queue, 'count', {
      agencyId: t.agencyA,
      locationId: t.locationA1,
      kind: 'count-assets',
    });
    expect(queue.added[0]?.data).toEqual({
      agencyId: t.agencyA,
      locationId: t.locationA1,
      kind: 'count-assets',
    });

    // Em tempo de execução também (payload montado sem tipagem, ex.: vindo de outro job).
    const loose = queue as unknown as Parameters<typeof enqueueForTenant>[0];
    await expect(enqueueForTenant(loose, 'count', { kind: 'count-assets' } as never)).rejects.toThrow(
      /agencyId/,
    );
    await expect(
      enqueueForTenant(loose, 'count', { agencyId: 'não-é-uuid', locationId: null } as never),
    ).rejects.toThrow(/agencyId/);
  });

  it('[FND-06.5] o processor roda no tenant do job e só vê os dados dele', async () => {
    const job = { data: { agencyId: t.agencyB, locationId: t.locationB1, kind: 'count-assets' } as CountJob };
    const ids = await processInTenant(job, async () => (await app.db.asset.findMany()).map((a) => a.id));
    expect(ids).toEqual([t.assetB1]);
  });

  it('[FND-06.5] job de agência (locationId null) vê dados da agência, mas nenhum asset', async () => {
    const job = { data: { agencyId: t.agencyA, locationId: null, kind: 'count-assets' } as CountJob };
    const seen = await processInTenant(job, async () => ({
      locations: await app.db.location.count(),
      assets: await app.db.asset.count(),
    }));
    expect(seen).toEqual({ locations: 2, assets: 0 });
  });

  it('[FND-06.5] job sem tenant é recusado antes de tocar no banco', async () => {
    let touched = false;
    const job = { data: { kind: 'count-assets' } as unknown as CountJob };
    await expect(
      processInTenant(job, async () => {
        touched = true;
      }),
    ).rejects.toThrow(/tenant/);
    expect(touched).toBe(false);
  });

  it('[FND-06.5] fora de qualquer job ou requisição, o cliente da aplicação não vê nada', async () => {
    expect(await app.db.asset.count()).toBe(0);
  });
});
