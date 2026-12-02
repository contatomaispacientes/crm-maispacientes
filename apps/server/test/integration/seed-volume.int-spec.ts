import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { parseSeedEnv, seed, SEED_AGENCY_ID } from '../../prisma/seed';
import { seedVolume } from '../../prisma/seed-volume';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { superClient } from '../db';

const OWNER = 'dona@volume.teste';
const CONFIG = { locations: 3, assets: 10, auditLogs: 7, members: 5, admins: 2 };

describe('seed de volume', () => {
  let db: PrismaClient;

  /** Apaga só o que o seed e o seed de volume criam: o banco é compartilhado entre os arquivos. */
  async function clean() {
    await db.auditLog.deleteMany({ where: { agencyId: SEED_AGENCY_ID } });
    await db.asset.deleteMany({ where: { location: { agencyId: SEED_AGENCY_ID } } });
    await db.locationUser.deleteMany({ where: { agencyId: SEED_AGENCY_ID } });
    await db.location.deleteMany({ where: { agencyId: SEED_AGENCY_ID } });
    await db.user.deleteMany({ where: { agencyId: SEED_AGENCY_ID } });
    await db.agency.deleteMany({ where: { id: SEED_AGENCY_ID } });
  }

  const counts = async () => ({
    locations: await db.location.count({
      where: { agencyId: SEED_AGENCY_ID, name: { startsWith: 'Carga ' } },
    }),
    assets: await db.asset.count({ where: { location: { agencyId: SEED_AGENCY_ID } } }),
    audit: await db.auditLog.count({ where: { agencyId: SEED_AGENCY_ID, entity: 'load' } }),
    admins: await db.user.count({
      where: { agencyId: SEED_AGENCY_ID, agencyRole: 'ADMIN', email: { endsWith: '@carga.local' } },
    }),
    members: await db.user.count({
      where: { agencyId: SEED_AGENCY_ID, agencyRole: 'MEMBER', email: { endsWith: '@carga.local' } },
    }),
  });

  beforeAll(() => {
    db = superClient();
  });
  beforeEach(async () => {
    await clean();
    await seed(
      parseSeedEnv({
        NODE_ENV: 'production',
        DATABASE_URL: inject('databaseUrl'),
        SEED_OWNER_EMAIL: OWNER,
        SEED_OWNER_PASSWORD: 'uma-senha-bem-comprida',
      }),
    );
  });
  afterAll(async () => {
    await clean();
    await db.$disconnect();
  });

  it('[FND-NF1] cria o volume pedido e rodar de novo não duplica nada', async () => {
    const run = () => seedVolume(inject('databaseUrl'), OWNER, CONFIG);
    await run();
    // 10 assets em 3 sub-contas: arredonda para cima, 4 por sub-conta.
    expect(await counts()).toEqual({ locations: 3, assets: 12, audit: 7, admins: 2, members: 5 });

    const second = await run();
    expect(second).toEqual({ createdUsers: 0, createdAssets: 0, createdAudit: 0 });
    expect(await counts()).toEqual({ locations: 3, assets: 12, audit: 7, admins: 2, members: 5 });
  });
});
