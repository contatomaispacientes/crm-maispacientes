/**
 * Schema da spec 07 (data-model.md, "Tabelas da spec 07"): configurações e envios do relatório
 * isolados por RLS, CHECKs, um envio automático por sub-conta e mês, e o que o crm_system lê.
 */
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { AppPrismaService } from '../../src/prisma/app-prisma.service';
import { rawClient, seedTenants, superClient, type TenantFixture } from '../db';

interface Scope {
  agencyId: string;
  locationId: string;
  userId: string;
  deliveryId: string;
}

let su: PrismaClient;
let system: PrismaClient;
let app: AppPrismaService;
let t: TenantFixture;
let a1: Scope;
let a2: Scope;
let b1: Scope;

const CHECK = /check constraint/i;
const RLS = /row-level security/i;
const UNIQUE = /unique constraint/i;
const PERMISSION_DENIED = /permission denied/i;
const MONTH = (month: string) => new Date(`${month}-01T00:00:00Z`);

const settingsData = (s: Pick<Scope, 'locationId' | 'userId'>) => ({
  locationId: s.locationId,
  enabled: true,
  recipients: ['dono@clinica.com'],
  updatedBy: s.userId,
});
const deliveryData = (s: Pick<Scope, 'locationId' | 'userId'>, extra: Record<string, unknown> = {}) => ({
  locationId: s.locationId,
  month: MONTH('2026-10'),
  kind: 'MANUAL' as const,
  status: 'PENDING' as const,
  recipientsCount: 1,
  requestedBy: s.userId,
  ...extra,
});

async function seedScope(agencyId: string, locationId: string): Promise<Scope> {
  const { id: userId } = await su.user.findFirstOrThrow({ where: { agencyId } });
  const base = { locationId, userId };
  await su.reportSettings.create({ data: settingsData(base) });
  const { id: deliveryId } = await su.reportDelivery.create({
    data: deliveryData(base, { kind: 'AUTO', requestedBy: null, month: MONTH('2026-11') }),
  });
  return { agencyId, locationId, userId, deliveryId };
}

const inside = <T>(s: Scope, fn: () => Promise<T>) =>
  runInTenant({ agencyId: s.agencyId, locationId: s.locationId }, fn);

beforeAll(async () => {
  su = superClient();
  system = rawClient(inject('systemDatabaseUrl'));
  app = new AppPrismaService({ DATABASE_URL: inject('databaseUrl') });
  t = await seedTenants(su);
  a1 = await seedScope(t.agencyA, t.locationA1);
  a2 = await seedScope(t.agencyA, t.locationA2);
  b1 = await seedScope(t.agencyB, t.locationB1);
});

afterAll(async () => {
  await app.onModuleDestroy();
  await Promise.all([su.$disconnect(), system.$disconnect()]);
});

describe('[REL-05.2] RLS das configurações e dos envios', () => {
  const readAll = async () => [
    ...(await app.db.reportSettings.findMany()).map((r) => r.locationId),
    ...(await app.db.reportDelivery.findMany()).map((r) => r.locationId),
  ];

  it('[REL-05.2] a sub-conta A1 lê só a configuração e os envios dela', async () => {
    const seen = await inside(a1, readAll);
    expect(seen).toHaveLength(2);
    expect(new Set(seen)).toEqual(new Set([a1.locationId]));
  });

  it('[REL-05.2] sem contexto, nenhuma linha', async () => {
    expect(await readAll()).toEqual([]);
  });

  it('[REL-05.2] A1 não cria configuração nem envio em A2 ou B1', async () => {
    for (const other of [a2, b1]) {
      await expect(
        inside(a1, () => app.db.reportSettings.create({ data: settingsData(other) })),
      ).rejects.toThrow(RLS);
      await expect(
        inside(a1, () => app.db.reportDelivery.create({ data: deliveryData(other) })),
      ).rejects.toThrow(RLS);
    }
  });

  it('[REL-05.2] A1 não altera nem apaga configuração ou envio de outra sub-conta', async () => {
    const counts = await inside(a1, async () => [
      await app.db.reportSettings.updateMany({
        where: { locationId: a2.locationId },
        data: { recipients: [], enabled: false },
      }),
      await app.db.reportSettings.deleteMany({ where: { locationId: b1.locationId } }),
      await app.db.reportDelivery.updateMany({ where: { id: a2.deliveryId }, data: { status: 'FAILED' } }),
      await app.db.reportDelivery.deleteMany({ where: { id: b1.deliveryId } }),
    ]);
    expect(counts.map((r) => r.count)).toEqual([0, 0, 0, 0]);
  });

  it('[REL-04.1] A1 grava e lê a própria configuração', async () => {
    const saved = await inside(a1, () =>
      app.db.reportSettings.update({
        where: { locationId: a1.locationId },
        data: { recipients: ['dono@clinica.com', 'secretaria@clinica.com'] },
      }),
    );
    expect(saved).toMatchObject({
      enabled: true,
      recipients: ['dono@clinica.com', 'secretaria@clinica.com'],
    });
  });
});

describe('[REL-04.1] limites das colunas', () => {
  const updateSettings = (data: Record<string, unknown>) =>
    su.reportSettings.update({ where: { locationId: a2.locationId }, data });
  const updateDelivery = (data: Record<string, unknown>) =>
    su.reportDelivery.update({ where: { id: a2.deliveryId }, data });

  it('[REL-04.1] de 0 a 5 destinos; ligado, ao menos 1', async () => {
    const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((x) => `${x}@clinica.com`);
    await expect(updateSettings({ recipients: six })).rejects.toThrow(CHECK);
    await expect(updateSettings({ enabled: true, recipients: [] })).rejects.toThrow(CHECK);
    await updateSettings({ enabled: false, recipients: [] });
    await updateSettings({ enabled: true, recipients: six.slice(0, 5) });
  });

  it('[REL-04.1] e-mails guardados em minúsculas (sem diferenciar maiúsculas na comparação)', async () => {
    await expect(updateSettings({ recipients: ['Dono@Clinica.com'] })).rejects.toThrow(CHECK);
  });

  it('[REL-04.1] configuração nova nasce desligada e sem destinos', async () => {
    const location = await su.location.create({
      data: { agencyId: t.agencyA, name: `Nova ${a1.deliveryId}` },
    });
    const created = await su.reportSettings.create({
      data: { locationId: location.id, updatedBy: a1.userId },
    });
    expect(created).toMatchObject({ enabled: false, recipients: [] });
  });

  it('[REL-04.3] tentativas de 0 a 3 e contagem de destinos não negativa', async () => {
    await expect(updateDelivery({ attempts: 4 })).rejects.toThrow(CHECK);
    await expect(updateDelivery({ attempts: -1 })).rejects.toThrow(CHECK);
    await expect(updateDelivery({ recipientsCount: -1 })).rejects.toThrow(CHECK);
    await updateDelivery({ attempts: 3 });
  });

  it('[REL-04.2] o mês é sempre o dia 1', async () => {
    await expect(updateDelivery({ month: new Date('2026-11-15T00:00:00Z') })).rejects.toThrow(CHECK);
  });

  it('[REL-04.2] envio automático não tem quem pediu; o manual pode ter', async () => {
    await expect(updateDelivery({ requestedBy: a2.userId })).rejects.toThrow(CHECK);
    await su.reportDelivery.create({ data: deliveryData(a2, { requestedBy: null }) });
  });
});

describe('[REL-04.2] um envio automático por sub-conta e mês', () => {
  it('[REL-04.2] o segundo AUTO do mesmo mês é recusado pelo banco', async () => {
    await expect(
      su.reportDelivery.create({
        data: deliveryData(a1, { kind: 'AUTO', requestedBy: null, month: MONTH('2026-11') }),
      }),
    ).rejects.toThrow(UNIQUE);
  });

  it('[REL-04.4] envios manuais do mesmo mês convivem com o automático', async () => {
    await su.reportDelivery.create({ data: deliveryData(a1, { month: MONTH('2026-11') }) });
    await su.reportDelivery.create({ data: deliveryData(a1, { month: MONTH('2026-11') }) });
    await su.reportDelivery.create({
      data: deliveryData(a1, { kind: 'AUTO', requestedBy: null, month: MONTH('2026-12') }),
    });
  });
});

describe('[REL-05.2] crm_system lê só o que a varredura usa', () => {
  it('[REL-04.2] lê se o envio está ligado e os meses com envio, de todas as sub-contas', async () => {
    const settings = await system.$queryRaw<{ location_id: string }[]>`
      SELECT location_id::text, enabled FROM report_settings`;
    expect(settings.map((r) => r.location_id)).toEqual(
      expect.arrayContaining([a1.locationId, a2.locationId, b1.locationId]),
    );
    const deliveries = await system.$queryRaw<{ location_id: string }[]>`
      SELECT location_id::text, month, kind FROM report_deliveries`;
    expect(deliveries.map((r) => r.location_id)).toEqual(
      expect.arrayContaining([a1.locationId, a2.locationId, b1.locationId]),
    );
  });

  it('[REL-04.2] lê id, agência, fuso e situação das sub-contas', async () => {
    const rows = await system.$queryRaw<{ id: string }[]>`
      SELECT id::text, agency_id, timezone, status FROM locations`;
    expect(rows.map((r) => r.id)).toEqual(expect.arrayContaining([a1.locationId, b1.locationId]));
  });

  type Attempt = (db: PrismaClient) => Promise<unknown>;
  const denied: [string, Attempt][] = [
    ['e-mails de destino', (db) => db.$queryRaw`SELECT recipients FROM report_settings`],
    ['SELECT * de report_settings', (db) => db.$queryRaw`SELECT * FROM report_settings`],
    ['situação dos envios', (db) => db.$queryRaw`SELECT status, attempts FROM report_deliveries`],
    ['quem pediu o envio', (db) => db.$queryRaw`SELECT requested_by FROM report_deliveries`],
    ['SELECT * de report_deliveries', (db) => db.$queryRaw`SELECT * FROM report_deliveries`],
    ['escrita', (db) => db.$executeRaw`UPDATE report_settings SET enabled = false`],
    [
      'criar envio',
      (db) =>
        db.$executeRaw`INSERT INTO report_deliveries (id, location_id, month, kind, status, recipients_count, updated_at)
          VALUES (gen_random_uuid(), gen_random_uuid(), '2026-11-01', 'AUTO', 'PENDING', 1, now())`,
    ],
  ];

  it.each(denied)('[REL-04.6] %s é negado', async (_name, attempt) => {
    await expect(attempt(system)).rejects.toThrow(PERMISSION_DENIED);
  });
});
