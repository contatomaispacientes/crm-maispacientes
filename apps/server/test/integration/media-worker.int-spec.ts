/**
 * Consumidores da fila `media`: `delete-object` (FND-09.4, FND-09.5), dentro do tenant e sem apagar
 * o que está pronto; `asset-probe` (AGE-02.1), medição pelo storage de verdade.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplicationContext } from '@nestjs/common';
import type { Job } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorker } from '../../src/app/bootstrap';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { StorageAdapter } from '../../src/integrations/storage/storage.adapter';
import type { AssetJob, DeleteObjectJob } from '../../src/modules/media/media-queue';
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

describe('[AGE-02.1] fila media: asset-probe', () => {
  const probe = (data: Partial<AssetJob>) =>
    worker.get(MediaProcessor).process({ id: randomUUID(), name: 'asset-probe', data } as Job<AssetJob>);
  const fixture = (name: string) => readFileSync(join(__dirname, '../fixtures/media', name));

  /** Grava a amostra na chave do asset e marca o asset como pronto, com o tipo dela. */
  async function readyWith(assetId: string, locationId: string, name: string, mime: string) {
    const bytes = fixture(name);
    await worker.get(StorageAdapter).put(keyOf(locationId, assetId), bytes, mime);
    await db.asset.update({
      where: { id: assetId },
      data: {
        status: 'READY',
        mime,
        kind: mime.startsWith('video/') ? 'VIDEO' : 'IMAGE',
        sizeBytes: bytes.length,
      },
    });
  }

  const measures = (id: string) =>
    db.asset.findUniqueOrThrow({ where: { id }, select: { width: true, height: true, durationMs: true } });

  it('[AGE-02.1] vídeo girado: grava largura, altura e duração lidas do storage', async () => {
    await readyWith(ids.assetA1, ids.locationA1, 'rotated.mp4', 'video/mp4');
    await probe({ agencyId: ids.agencyA, locationId: ids.locationA1, assetId: ids.assetA1 });
    const { width, height, durationMs } = await measures(ids.assetA1);
    expect({ width, height }).toEqual({ width: 36, height: 64 });
    expect(durationMs).toBeGreaterThanOrEqual(2000);
  });

  it('[AGE-02.1] arquivo que não confere com o tipo deixa nulo, sem erro', async () => {
    await readyWith(ids.assetA1, ids.locationA1, 'image.png', 'image/png');
    await db.asset.update({ where: { id: ids.assetA1 }, data: { mime: 'image/jpeg', width: 1, height: 1 } });
    await probe({ agencyId: ids.agencyA, locationId: ids.locationA1, assetId: ids.assetA1 });
    expect(await measures(ids.assetA1)).toEqual({ width: null, height: null, durationMs: null });
  });

  it('[AGE-02.1] asset pendente ou PDF não é medido nem lido', async () => {
    const read = vi.spyOn(worker.get(StorageAdapter), 'readRange');
    await probe({ agencyId: ids.agencyA, locationId: ids.locationA1, assetId: ids.assetA1 });
    await db.asset.update({
      where: { id: ids.assetA1 },
      data: { status: 'READY', kind: 'DOCUMENT', mime: 'application/pdf' },
    });
    await probe({ agencyId: ids.agencyA, locationId: ids.locationA1, assetId: ids.assetA1 });
    expect(read).not.toHaveBeenCalled();
  });

  it('[AGE-02.1] falha do storage sobe para nova tentativa', async () => {
    await db.asset.update({ where: { id: ids.assetA1 }, data: { status: 'READY', mime: 'image/png' } });
    vi.spyOn(worker.get(StorageAdapter), 'readRange').mockRejectedValue(new Error('storage fora'));
    await expect(
      probe({ agencyId: ids.agencyA, locationId: ids.locationA1, assetId: ids.assetA1 }),
    ).rejects.toThrow('storage fora');
  });

  it('[FND-06.5] o tenant do job limita o alcance: asset de outra sub-conta não é lido nem gravado', async () => {
    await db.asset.update({ where: { id: ids.assetB1 }, data: { status: 'READY', mime: 'image/png' } });
    const read = vi.spyOn(worker.get(StorageAdapter), 'readRange');
    await probe({ agencyId: ids.agencyA, locationId: ids.locationA1, assetId: ids.assetB1 });
    expect(read).not.toHaveBeenCalled();
    await expect(probe({ agencyId: ids.agencyA, locationId: null, assetId: ids.assetA1 })).rejects.toThrow();
  });
});
