import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { AppPrismaService } from '../../src/prisma/app-prisma.service';
import { seedTenants, superClient, type TenantFixture } from '../db';

let app: AppPrismaService;
let su: PrismaClient;
let t: TenantFixture;

const inA1 = <T>(fn: () => Promise<T>) => runInTenant({ agencyId: t.agencyA, locationId: t.locationA1 }, fn);

beforeAll(async () => {
  su = superClient();
  t = await seedTenants(su);
  app = new AppPrismaService({ DATABASE_URL: inject('databaseUrl') });
});

afterAll(async () => {
  await app.onModuleDestroy();
  await su.$disconnect();
});

describe('[FND-06.4] RLS: sem contexto, nenhuma linha', () => {
  it('[FND-06.4] crm_app sem sub-conta nem agência no contexto não vê nada', async () => {
    // Os dados existem (o superusuário vê), mas a aplicação sem contexto não enxerga.
    expect(await su.asset.count()).toBeGreaterThanOrEqual(3);
    expect(await app.db.asset.count()).toBe(0);
    expect(await app.db.location.count()).toBe(0);
    expect(await app.db.agency.count()).toBe(0);
    expect(await app.db.locationUser.count()).toBe(0);
    expect(await app.db.auditLog.count()).toBe(0);
  });

  it('[FND-06.4] SQL cru pelo cliente da aplicação também passa pelo RLS', async () => {
    const [row] = await app.db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM assets`;
    expect(Number(row?.n)).toBe(0);
  });
});

describe('[FND-06.4] RLS: com contexto, só o próprio tenant', () => {
  it('[FND-06.4] sub-conta A1 vê só os assets de A1', async () => {
    const ids = await inA1(async () => (await app.db.asset.findMany()).map((a) => a.id));
    expect(ids).toEqual([t.assetA1]);
  });

  it('[FND-06.4] agência A vê as próprias sub-contas e a própria agência, nunca as da B', async () => {
    const { locations, agencies } = await inA1(async () => ({
      locations: (await app.db.location.findMany()).map((l) => l.id).sort(),
      agencies: (await app.db.agency.findMany()).map((a) => a.id),
    }));
    expect(locations).toEqual([t.locationA1, t.locationA2].sort());
    expect(agencies).toEqual([t.agencyA]);
  });

  it('[FND-06.4] asset de outra sub-conta "não existe" (mesma agência ou não)', async () => {
    const found = await inA1(async () => ({
      a2: await app.db.asset.findUnique({ where: { id: t.assetA2 } }),
      b1: await app.db.asset.findUnique({ where: { id: t.assetB1 } }),
    }));
    expect(found).toEqual({ a2: null, b1: null });
  });

  it('[FND-06.4] SQL cru com contexto vê só o tenant', async () => {
    const ids = await inA1(async () =>
      (await app.db.$queryRaw<{ id: string }[]>`SELECT id::text FROM assets`).map((r) => r.id),
    );
    expect(ids).toEqual([t.assetA1]);
  });

  it('[FND-06.4] contextos simultâneos não vazam um para o outro', async () => {
    const [a1, b1] = await Promise.all([
      inA1(() => app.db.asset.findMany()),
      runInTenant({ agencyId: t.agencyB, locationId: t.locationB1 }, () => app.db.asset.findMany()),
    ]);
    expect(a1.map((a) => a.id)).toEqual([t.assetA1]);
    expect(b1.map((a) => a.id)).toEqual([t.assetB1]);
  });
});

describe('[FND-06.4] RLS: escrita fora do tenant é barrada', () => {
  it('[FND-06.4] INSERT com location_id de outra sub-conta viola a política', async () => {
    const creator = (await su.user.findFirstOrThrow({ where: { agencyId: t.agencyA } })).id;
    const attempt = inA1(() =>
      app.db.asset.create({
        data: {
          locationId: t.locationB1,
          createdBy: creator,
          kind: 'IMAGE',
          fileName: 'invasor.jpg',
          storageKey: `locations/${t.locationB1}/assets/invasor-${t.agencyA}`,
          mime: 'image/jpeg',
          sizeBytes: 1n,
        },
      }),
    );
    await expect(attempt).rejects.toThrow(/row-level security/i);
  });

  it('[FND-06.4] criar sub-conta em outra agência viola a política', async () => {
    const attempt = inA1(() => app.db.location.create({ data: { agencyId: t.agencyB, name: 'Invasora' } }));
    await expect(attempt).rejects.toThrow(/row-level security/i);
  });

  it('[FND-06.4] UPDATE e DELETE em asset de outra sub-conta não afetam nada', async () => {
    const result = await inA1(async () => ({
      updated: await app.db.asset.updateMany({
        where: { id: t.assetB1 },
        data: { fileName: 'alterado.jpg' },
      }),
      deleted: await app.db.asset.deleteMany({ where: { id: t.assetB1 } }),
    }));
    expect(result).toEqual({ updated: { count: 0 }, deleted: { count: 0 } });
    const intact = await su.asset.findUniqueOrThrow({ where: { id: t.assetB1 } });
    expect(intact.fileName).toBe('foto.jpg');
  });

  it('[FND-06.4] mover um asset para outra sub-conta (UPDATE do location_id) é barrado', async () => {
    const attempt = inA1(() =>
      app.db.asset.update({ where: { id: t.assetA1 }, data: { locationId: t.locationB1 } }),
    );
    await expect(attempt).rejects.toThrow(/row-level security/i);
  });
});

describe('[FND-06.4] tenantTransaction', () => {
  it('[FND-06.4] várias operações atômicas, todas no tenant do contexto', async () => {
    const seen = await inA1(() =>
      app.tenantTransaction(async (tx) => {
        const before = await tx.asset.count();
        const others = await tx.asset.findUnique({ where: { id: t.assetB1 } });
        return { before, others };
      }),
    );
    expect(seen).toEqual({ before: 1, others: null });
  });

  it('[FND-06.4] o contexto da transação não vaza para a conexão depois', async () => {
    await inA1(() => app.tenantTransaction((tx) => tx.asset.count()));
    // Mesmo pool, sem contexto: continua vendo zero (set_config é local à transação).
    expect(await app.db.asset.count()).toBe(0);
  });
});
