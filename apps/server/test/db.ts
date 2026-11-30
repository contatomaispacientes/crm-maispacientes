import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { inject } from 'vitest';
import { PrismaClient } from '../src/generated/prisma/client';

/** Cliente Prisma "cru" conectado com a URL dada (sem a extensão de tenant). */
export function rawClient(url: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
}

/** Superusuário: ignora o RLS. Só para montar e conferir dados nos testes. */
export const superClient = () => rawClient(inject('superDatabaseUrl'));

export interface TenantFixture {
  agencyA: string;
  agencyB: string;
  /** Duas sub-contas na agência A e uma na B. */
  locationA1: string;
  locationA2: string;
  locationB1: string;
  assetA1: string;
  assetA2: string;
  assetB1: string;
}

/** Duas agências, três sub-contas, um asset em cada, vínculos e auditoria. Ids novos a cada chamada. */
export async function seedTenants(db: PrismaClient): Promise<TenantFixture> {
  const ids = {
    agencyA: randomUUID(),
    agencyB: randomUUID(),
    locationA1: randomUUID(),
    locationA2: randomUUID(),
    locationB1: randomUUID(),
    assetA1: randomUUID(),
    assetA2: randomUUID(),
    assetB1: randomUUID(),
  };
  const suffix = ids.agencyA.slice(0, 8);
  await db.agency.createMany({
    data: [
      { id: ids.agencyA, name: `Agência A ${suffix}` },
      { id: ids.agencyB, name: `Agência B ${suffix}` },
    ],
  });
  await db.location.createMany({
    data: [
      { id: ids.locationA1, agencyId: ids.agencyA, name: 'Clínica A1' },
      { id: ids.locationA2, agencyId: ids.agencyA, name: 'Clínica A2' },
      { id: ids.locationB1, agencyId: ids.agencyB, name: 'Clínica B1' },
    ],
  });
  const userA = await db.user.create({
    data: { agencyId: ids.agencyA, name: 'Editor A', email: `a-${suffix}@teste.local`, agencyRole: 'MEMBER' },
  });
  const userB = await db.user.create({
    data: { agencyId: ids.agencyB, name: 'Editor B', email: `b-${suffix}@teste.local`, agencyRole: 'MEMBER' },
  });
  await db.locationUser.createMany({
    data: [
      { locationId: ids.locationA1, userId: userA.id, agencyId: ids.agencyA, role: 'EDITOR' },
      { locationId: ids.locationB1, userId: userB.id, agencyId: ids.agencyB, role: 'EDITOR' },
    ],
  });
  const asset = (id: string, locationId: string, createdBy: string) => ({
    id,
    locationId,
    createdBy,
    kind: 'IMAGE' as const,
    fileName: 'foto.jpg',
    storageKey: `locations/${locationId}/assets/${id}`,
    mime: 'image/jpeg',
    sizeBytes: 1000n,
  });
  await db.asset.createMany({
    data: [
      asset(ids.assetA1, ids.locationA1, userA.id),
      asset(ids.assetA2, ids.locationA2, userA.id),
      asset(ids.assetB1, ids.locationB1, userB.id),
    ],
  });
  await db.auditLog.createMany({
    data: [
      { agencyId: ids.agencyA, locationId: ids.locationA1, action: 'asset.uploaded', entity: 'asset' },
      { agencyId: ids.agencyB, locationId: ids.locationB1, action: 'asset.uploaded', entity: 'asset' },
    ],
  });
  return ids;
}
