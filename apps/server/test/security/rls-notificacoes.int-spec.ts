/**
 * Schema da spec 09 (data-model.md, "Tabelas da spec 09"): notificações e preferências isoladas
 * por agência (RLS), único por pessoa e evento, grupos sem repetição, cascatas e o crm_system sem
 * acesso.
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
  notificationId: string;
}

let su: PrismaClient;
let system: PrismaClient;
let app: AppPrismaService;
let t: TenantFixture;
let a: Scope;
let b: Scope;

const CHECK = /check constraint/i;
const RLS = /row-level security/i;
const UNIQUE = /unique constraint/i;
const FOREIGN_KEY = /foreign key/i;
const PERMISSION_DENIED = /permission denied/i;

const notificationData = (s: Pick<Scope, 'agencyId' | 'locationId' | 'userId'>, dedupeKey: string) => ({
  agencyId: s.agencyId,
  locationId: s.locationId,
  userId: s.userId,
  kind: 'APPROVAL_HELD' as const,
  data: { postId: s.locationId, targetId: s.locationId },
  dedupeKey,
});

async function seedScope(agencyId: string, locationId: string): Promise<Scope> {
  const { id: userId } = await su.user.findFirstOrThrow({ where: { agencyId } });
  const base = { agencyId, locationId, userId };
  const { id: notificationId } = await su.notification.create({ data: notificationData(base, 'seed') });
  await su.notificationPreference.create({ data: { userId, agencyId, emailDisabled: ['REPORTS'] } });
  return { ...base, notificationId };
}

const inAgency = <T>(s: Pick<Scope, 'agencyId'>, fn: () => Promise<T>) =>
  runInTenant({ agencyId: s.agencyId }, fn);

beforeAll(async () => {
  su = superClient();
  system = rawClient(inject('systemDatabaseUrl'));
  app = new AppPrismaService({ DATABASE_URL: inject('databaseUrl') });
  t = await seedTenants(su);
  a = await seedScope(t.agencyA, t.locationA1);
  b = await seedScope(t.agencyB, t.locationB1);
});

afterAll(async () => {
  await app.onModuleDestroy();
  await Promise.all([su.$disconnect(), system.$disconnect()]);
});

describe('[NOT-05.2] RLS das notificações e preferências', () => {
  const readAll = async () => [
    ...(await app.db.notification.findMany()).map((r) => r.agencyId),
    ...(await app.db.notificationPreference.findMany()).map((r) => r.agencyId),
  ];

  it('[NOT-05.2] a agência A lê só as próprias linhas', async () => {
    const seen = await inAgency(a, readAll);
    expect(seen).toHaveLength(2);
    expect(new Set(seen)).toEqual(new Set([a.agencyId]));
  });

  it('[NOT-05.2] sem app.agency_id, nenhuma linha', async () => {
    expect(await readAll()).toEqual([]);
  });

  it('[NOT-05.2] a agência A não cria notificação nem preferência na B', async () => {
    await expect(
      inAgency(a, () => app.db.notification.create({ data: notificationData(b, 'invasao') })),
    ).rejects.toThrow(RLS);
    const { id: otherUser } = await su.user.create({
      data: {
        agencyId: t.agencyB,
        name: 'Outro B',
        email: `outro-${b.notificationId}@teste.local`,
        agencyRole: 'MEMBER',
      },
    });
    await expect(
      inAgency(a, () =>
        app.db.notificationPreference.create({ data: { userId: otherUser, agencyId: b.agencyId } }),
      ),
    ).rejects.toThrow(RLS);
  });

  it('[NOT-05.2] a agência A não marca, altera nem apaga linhas da B', async () => {
    const counts = await inAgency(a, async () => [
      await app.db.notification.updateMany({ where: { id: b.notificationId }, data: { readAt: new Date() } }),
      await app.db.notification.deleteMany({ where: { agencyId: b.agencyId } }),
      await app.db.notificationPreference.updateMany({
        where: { userId: b.userId },
        data: { emailDisabled: [] },
      }),
      await app.db.notificationPreference.deleteMany({ where: { userId: b.userId } }),
    ]);
    expect(counts.map((r) => r.count)).toEqual([0, 0, 0, 0]);
  });

  it('[NOT-01.4] a agência A marca a própria notificação como lida', async () => {
    const saved = await inAgency(a, () =>
      app.db.notification.update({ where: { id: a.notificationId }, data: { readAt: new Date() } }),
    );
    expect(saved.readAt).toBeInstanceOf(Date);
  });
});

describe('[NOT-04.3] regras das colunas', () => {
  it('[NOT-04.3] uma notificação por pessoa e chave de evento', async () => {
    await expect(su.notification.create({ data: notificationData(a, 'seed') })).rejects.toThrow(UNIQUE);
    const created = await su.notification.createMany({
      data: [notificationData(a, 'seed'), notificationData(a, 'outra')],
      skipDuplicates: true,
    });
    expect(created.count).toBe(1);
  });

  it('[NOT-05.2] a sub-conta precisa ser da mesma agência da notificação', async () => {
    await expect(
      su.notification.create({ data: { ...notificationData(a, 'cruzada'), locationId: t.locationB1 } }),
    ).rejects.toThrow(FOREIGN_KEY);
  });

  it('[NOT-04.1] preferências: grupos sem repetição; nova linha começa sem nada desligado', async () => {
    await expect(
      su.notificationPreference.update({
        where: { userId: a.userId },
        data: { emailDisabled: ['APPROVAL', 'APPROVAL'] },
      }),
    ).rejects.toThrow(CHECK);
    await su.notificationPreference.update({
      where: { userId: a.userId },
      data: { emailDisabled: ['APPROVAL', 'PUBLISHING', 'CONNECTIONS', 'REPORTS'] },
    });
    const { id: userId } = await su.user.create({
      data: {
        agencyId: t.agencyA,
        name: 'Nova A',
        email: `nova-${a.notificationId}@teste.local`,
        agencyRole: 'MEMBER',
      },
    });
    const created = await su.notificationPreference.create({ data: { userId, agencyId: t.agencyA } });
    expect(created.emailDisabled).toEqual([]);
  });

  it('[NOT-01.6] apagar a sub-conta ou a pessoa leva as notificações junto', async () => {
    const location = await su.location.create({
      data: { agencyId: t.agencyA, name: `Temp ${a.notificationId}` },
    });
    const { id: userId } = await su.user.create({
      data: {
        agencyId: t.agencyA,
        name: 'Temp',
        email: `temp-${a.notificationId}@teste.local`,
        agencyRole: 'MEMBER',
      },
    });
    const scope = { agencyId: t.agencyA, locationId: location.id, userId };
    await su.notification.create({ data: notificationData(scope, 'x') });
    await su.notification.create({ data: notificationData({ ...scope, locationId: a.locationId }, 'y') });
    await su.notificationPreference.create({ data: { userId, agencyId: t.agencyA } });

    await su.location.delete({ where: { id: location.id } });
    expect(await su.notification.count({ where: { userId } })).toBe(1);
    await su.user.delete({ where: { id: userId } });
    expect(await su.notification.count({ where: { userId } })).toBe(0);
    expect(await su.notificationPreference.count({ where: { userId } })).toBe(0);
  });
});

describe('[NOT-NF1] índices da lista e da contagem', () => {
  it('[NOT-NF1] índice parcial das não lidas por pessoa, lista por pessoa e data, e data para a limpeza', async () => {
    const rows = await su.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'notifications'`;
    const def = (name: string) => rows.find((r) => r.indexname === name)?.indexdef ?? '';
    expect(def('notifications_user_id_unread_idx')).toMatch(/\(user_id\) WHERE \(read_at IS NULL\)/);
    expect(def('notifications_user_id_created_at_idx')).toMatch(/\(user_id, created_at DESC\)/);
    expect(def('notifications_created_at_idx')).toMatch(/\(created_at\)/);
  });
});

describe('[NOT-05.2] crm_system sem acesso às notificações', () => {
  type Attempt = (db: PrismaClient) => Promise<unknown>;
  const denied: [string, Attempt][] = [
    ['ler notificações', (db) => db.$queryRaw`SELECT id FROM notifications`],
    ['ler preferências', (db) => db.$queryRaw`SELECT user_id FROM notification_preferences`],
    ['apagar notificações', (db) => db.$executeRaw`DELETE FROM notifications`],
  ];

  it.each(denied)('[NOT-05.2] %s é negado', async (_name, attempt) => {
    await expect(attempt(system)).rejects.toThrow(PERMISSION_DENIED);
  });

  it('[NOT-01.7] lê os ids das agências (limpeza por agência)', async () => {
    const rows = await system.$queryRaw<{ id: string }[]>`SELECT id::text FROM agencies`;
    expect(rows.map((r) => r.id)).toEqual(expect.arrayContaining([t.agencyA, t.agencyB]));
  });
});
