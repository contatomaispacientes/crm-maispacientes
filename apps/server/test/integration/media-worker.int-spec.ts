/** Consumidor `delete-object` (FND-09.4, FND-09.5): dentro do tenant e sem apagar o que está pronto. */
import { randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import type { Job } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorker } from '../../src/app/bootstrap';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { StorageAdapter } from '../../src/integrations/storage/storage.adapter';
import type { DeleteObjectJob } from '../../src/modules/media/media-queue';
import { MediaProcessor } from '../../src/modules/media/media.processor';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { testEnv } from '../test-api';

let worker: INestApplicationContext;
let db: PrismaClient;
let ids: TenantFixture;

const run = (data: Partial<DeleteObjectJob>) =>
  worker
    .get(MediaProcessor)
    .process({ id: randomUUID(), name: 'delete-object', data } as Job<DeleteObjectJob>);

beforeAll(async () => {
  db = superClient();
  Object.assign(process.env, testEnv());
  worker = await createWorker();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  ids = await seedTenants(db);
});

afterAll(async () => {
  await worker.close();
  await db.$disconnect();
});

const spyDelete = () => vi.spyOn(worker.get(StorageAdapter), 'delete').mockResolvedValue();
const keyOf = (locationId: string, assetId: string) => `locations/${locationId}/assets/${assetId}`;

describe('fila media: delete-object', () => {
  it('[FND-09.5] asset ainda PENDING: apaga objeto e linha', async () => {
    const remove = spyDelete();
    await run({ agencyId: ids.agencyA, locationId: ids.locationA1, assetId: ids.assetA1 });
    expect(await db.asset.findUnique({ where: { id: ids.assetA1 } })).toBeNull();
    expect(remove).toHaveBeenCalledExactlyOnceWith(keyOf(ids.locationA1, ids.assetA1));
  });

  it('[FND-09.5] asset confirmado depois do enfileiramento não é apagado', async () => {
    const remove = spyDelete();
    await db.asset.update({ where: { id: ids.assetA1 }, data: { status: 'READY' } });
    await run({ agencyId: ids.agencyA, locationId: ids.locationA1, assetId: ids.assetA1 });
    expect(await db.asset.count({ where: { id: ids.assetA1 } })).toBe(1);
    expect(remove).not.toHaveBeenCalled();
  });

  it('[FND-09.4] linha já excluída: apaga o objeto, e repetir não falha', async () => {
    const remove = spyDelete();
    const job = { agencyId: ids.agencyA, locationId: ids.locationA1, assetId: randomUUID() };
    await run(job);
    await run(job);
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it('[FND-06.5] o tenant do job limita o alcance: asset de outra sub-conta fica intacto', async () => {
    const remove = spyDelete();
    await run({ agencyId: ids.agencyA, locationId: ids.locationA1, assetId: ids.assetB1 });
    expect(await db.asset.count({ where: { id: ids.assetB1 } })).toBe(1);
    // A chave sai do tenant do job, nunca do asset alheio.
    expect(remove).toHaveBeenCalledExactlyOnceWith(keyOf(ids.locationA1, ids.assetB1));
  });

  it('[FND-06.5] job sem sub-conta, sem tenant ou com assetId que não é uuid é recusado', async () => {
    const remove = spyDelete();
    await expect(run({ agencyId: ids.agencyA, locationId: null, assetId: ids.assetA1 })).rejects.toThrow();
    await expect(
      run({ agencyId: ids.agencyA, locationId: ids.locationA1, assetId: '../../outra' }),
    ).rejects.toThrow();
    await expect(run({ assetId: ids.assetA1 })).rejects.toThrow('job sem tenant');
    expect(remove).not.toHaveBeenCalled();
  });
});
