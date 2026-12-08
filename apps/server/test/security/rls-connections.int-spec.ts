/**
 * Tabelas da spec 01 (data-model.md): isolamento por RLS, referências que não cruzam sub-contas,
 * unicidade da conta externa na agência e o que o crm_system consegue ler.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { AppPrismaService } from '../../src/prisma/app-prisma.service';
import { rawClient, seedTenants, superClient, type TenantFixture } from '../db';

interface Connection {
  agencyId: string;
  locationId: string;
  userId: string;
  inviteId: string;
  grantId: string;
  accountId: string;
  externalId: string;
}

let su: PrismaClient;
let system: PrismaClient;
let app: AppPrismaService;
let t: TenantFixture;
let a1: Connection;
let a2: Connection;
let b1: Connection;

const later = () => new Date(Date.now() + 86_400_000);

const grantData = (c: Pick<Connection, 'locationId' | 'userId'>) => ({
  locationId: c.locationId,
  authProvider: 'TIKTOK' as const,
  externalUserId: randomUUID(),
  status: 'ACTIVE' as const,
  accessTokenEnc: 'cifrado',
  scopes: ['user.info.basic'],
  createdByUserId: c.userId,
});

const accountData = (c: Pick<Connection, 'locationId'>) => ({
  locationId: c.locationId,
  platform: 'TIKTOK' as const,
  authProvider: 'TIKTOK' as const,
  type: 'TIKTOK_PROFILE' as const,
  externalId: randomUUID(),
  name: 'Perfil',
  status: 'ACTIVE' as const,
  statusChangedAt: new Date(),
  connectedAt: new Date(),
});

const inviteData = (c: Pick<Connection, 'locationId' | 'userId'>) => ({
  locationId: c.locationId,
  tokenHash: randomUUID(),
  platforms: ['TIKTOK' as const],
  expiresAt: later(),
  createdBy: c.userId,
});

/** Convite, grant, conta, claim e aviso de uma sub-conta, criados como superusuário. */
async function seedConnection(agencyId: string, locationId: string): Promise<Connection> {
  const { id: userId } = await su.user.findFirstOrThrow({ where: { agencyId } });
  const base = { agencyId, locationId, userId };
  const { id: inviteId } = await su.socialConnectInvite.create({ data: inviteData(base) });
  const { id: grantId } = await su.socialGrant.create({ data: grantData(base) });
  const account = await su.socialAccount.create({ data: { ...accountData(base), grantId } });
  const accountId = account.id;
  await su.socialAccountClaim.create({
    data: { agencyId, platform: 'TIKTOK', externalId: account.externalId, locationId, accountId },
  });
  await su.socialAccountNotice.create({ data: { accountId, locationId, kind: 'EXPIRY_7D', cycle: 0 } });
  return { ...base, inviteId, grantId, accountId, externalId: account.externalId };
}

const inside = <T>(c: Connection, fn: () => Promise<T>) =>
  runInTenant({ agencyId: c.agencyId, locationId: c.locationId }, fn);

beforeAll(async () => {
  su = superClient();
  system = rawClient(inject('systemDatabaseUrl'));
  app = new AppPrismaService({ DATABASE_URL: inject('databaseUrl') });
  t = await seedTenants(su);
  a1 = await seedConnection(t.agencyA, t.locationA1);
  a2 = await seedConnection(t.agencyA, t.locationA2);
  b1 = await seedConnection(t.agencyB, t.locationB1);
});

afterAll(async () => {
  await app.onModuleDestroy();
  await Promise.all([su.$disconnect(), system.$disconnect()]);
});

describe('[CON-11.4] RLS das tabelas de conexões', () => {
  const locations = async () => ({
    grants: (await app.db.socialGrant.findMany()).map((r) => r.locationId),
    accounts: (await app.db.socialAccount.findMany()).map((r) => r.locationId),
    invites: (await app.db.socialConnectInvite.findMany()).map((r) => r.locationId),
    notices: (await app.db.socialAccountNotice.findMany()).map((r) => r.locationId),
  });

  it('[CON-11.4] a sub-conta A1 lê só o que é dela', async () => {
    expect(await inside(a1, locations)).toEqual({
      grants: [a1.locationId],
      accounts: [a1.locationId],
      invites: [a1.locationId],
      notices: [a1.locationId],
    });
  });

  it('[CON-11.4] sem contexto, nenhuma linha das cinco tabelas', async () => {
    expect(await locations()).toEqual({ grants: [], accounts: [], invites: [], notices: [] });
    expect(await app.db.socialAccountClaim.count()).toBe(0);
  });

  it.each<[string, (c: Connection) => PromiseLike<unknown>]>([
    ['grant', (c: Connection) => app.db.socialGrant.create({ data: grantData(c) })],
    ['conta', (c: Connection) => app.db.socialAccount.create({ data: accountData(c) })],
    ['convite', (c: Connection) => app.db.socialConnectInvite.create({ data: inviteData(c) })],
    [
      'aviso',
      (c: Connection) =>
        app.db.socialAccountNotice.create({
          data: { accountId: c.accountId, locationId: c.locationId, kind: 'EXPIRY_1D', cycle: 0 },
        }),
    ],
  ])('[CON-11.4] A1 não insere %s em A2 nem em B1', async (_name, insert) => {
    for (const other of [a2, b1]) {
      await expect(inside(a1, async () => insert(other))).rejects.toThrow(/row-level security/i);
    }
  });

  it('[CON-11.4] A1 não altera nem apaga grant, conta, convite ou aviso de outra sub-conta', async () => {
    const counts = await inside(a1, async () => [
      await app.db.socialGrant.updateMany({ where: { id: b1.grantId }, data: { externalUserId: 'x' } }),
      await app.db.socialAccount.updateMany({ where: { id: a2.accountId }, data: { name: 'x' } }),
      await app.db.socialConnectInvite.deleteMany({ where: { id: a2.inviteId } }),
      await app.db.socialAccountNotice.deleteMany({ where: { accountId: b1.accountId } }),
    ]);
    expect(counts.map((r) => r.count)).toEqual([0, 0, 0, 0]);
  });
});

describe('[CON-11.4] referências não cruzam sub-contas, nem por fora do RLS', () => {
  const FOREIGN_KEY = /foreign key/i;

  it.each([
    ['conta → grant', () => su.socialAccount.create({ data: { ...accountData(a1), grantId: a2.grantId } })],
    [
      'conta → convite',
      () => su.socialAccount.create({ data: { ...accountData(a1), connectedViaInviteId: a2.inviteId } }),
    ],
    [
      'grant → convite',
      () =>
        su.socialGrant.create({
          data: { ...grantData(a1), createdByUserId: null, inviteId: a2.inviteId },
        }),
    ],
    [
      'aviso → conta',
      () =>
        su.socialAccountNotice.create({
          data: { accountId: a2.accountId, locationId: a1.locationId, kind: 'NEEDS_REAUTH', cycle: 0 },
        }),
    ],
    [
      'claim → conta',
      async () => {
        const account = await su.socialAccount.create({ data: accountData(a2) });
        return su.socialAccountClaim.create({
          data: {
            agencyId: a1.agencyId,
            platform: 'TIKTOK',
            externalId: randomUUID(),
            locationId: a1.locationId,
            accountId: account.id,
          },
        });
      },
    ],
    [
      'claim → sub-conta de outra agência',
      async () => {
        const account = await su.socialAccount.create({ data: accountData(b1) });
        return su.socialAccountClaim.create({
          data: {
            agencyId: a1.agencyId,
            platform: 'TIKTOK',
            externalId: randomUUID(),
            locationId: b1.locationId,
            accountId: account.id,
          },
        });
      },
    ],
  ])('[CON-11.4] %s de outra sub-conta é recusada', async (_name, attempt) => {
    await expect(attempt()).rejects.toThrow(FOREIGN_KEY);
  });

  it('[CON-11.4] apagar o grant solta a conta sem tirá-la da sub-conta', async () => {
    const grant = await su.socialGrant.create({ data: grantData(a1) });
    const account = await su.socialAccount.create({ data: { ...accountData(a1), grantId: grant.id } });
    await inside(a1, () => app.db.socialGrant.delete({ where: { id: grant.id } }));
    expect(await su.socialAccount.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject({
      grantId: null,
      locationId: a1.locationId,
    });
  });
});

describe('[CON-03.1] uma conta externa, uma sub-conta na agência', () => {
  it('[CON-03.1] a claim é visível na agência inteira, e só nela', async () => {
    const seen = await inside(a1, async () =>
      (await app.db.socialAccountClaim.findMany()).map((c) => c.accountId).sort(),
    );
    expect(seen).toEqual([a1.accountId, a2.accountId].sort());
  });

  it('[CON-03.1] a mesma conta externa não é reivindicada por duas sub-contas da agência', async () => {
    const duplicate = inside(a2, async () => {
      const account = await app.db.socialAccount.create({
        data: { ...accountData(a2), externalId: a1.externalId },
      });
      return app.db.socialAccountClaim.create({
        data: {
          agencyId: a2.agencyId,
          platform: 'TIKTOK',
          externalId: a1.externalId,
          locationId: a2.locationId,
          accountId: account.id,
        },
      });
    });
    await expect(duplicate).rejects.toThrow(/unique constraint/i);
  });

  it('[CON-03.1] outra agência pode ter a mesma conta externa', async () => {
    const account = await su.socialAccount.create({
      data: { ...accountData(b1), externalId: a1.externalId },
    });
    await expect(
      su.socialAccountClaim.create({
        data: {
          agencyId: b1.agencyId,
          platform: 'TIKTOK',
          externalId: a1.externalId,
          locationId: b1.locationId,
          accountId: account.id,
        },
      }),
    ).resolves.toMatchObject({ externalId: a1.externalId });
  });

  it('[CON-03.1] um registro de conta por sub-conta, rede e id externo', async () => {
    await expect(
      su.socialAccount.create({ data: { ...accountData(a1), externalId: a1.externalId } }),
    ).rejects.toThrow(/unique constraint/i);
  });
});

describe('[CON-01.3] restrições do grant e do convite', () => {
  it('[CON-01.3] um grant ativo por sub-conta, provedor e usuário da rede; pendentes podem repetir', async () => {
    const data = grantData(a1);
    await su.socialGrant.create({ data });
    await expect(su.socialGrant.create({ data })).rejects.toThrow(/unique constraint/i);
    await su.socialGrant.create({ data: { ...data, status: 'PENDING' } });
    await su.socialGrant.create({ data: { ...data, status: 'PENDING' } });
  });

  it('[CON-01.3] o grant tem exatamente um autor: usuário ou convite', async () => {
    const CHECK = /check constraint/i;
    await expect(
      su.socialGrant.create({ data: { ...grantData(a1), inviteId: a1.inviteId } }),
    ).rejects.toThrow(CHECK);
    await expect(
      su.socialGrant.create({ data: { ...grantData(a1), createdByUserId: null } }),
    ).rejects.toThrow(CHECK);
  });

  it('[CON-09.1] convite sem nenhuma rede é recusado', async () => {
    await expect(
      su.socialConnectInvite.create({ data: { ...inviteData(a1), platforms: [] } }),
    ).rejects.toThrow(/check constraint/i);
  });
});

describe('[CON-11.5] crm_system lê só ids, prazos e estado', () => {
  const PERMISSION_DENIED = /permission denied/i;

  it('[CON-11.5] lê as colunas que as varreduras usam, de todas as sub-contas', async () => {
    const grants = await system.$queryRaw<{ location_id: string }[]>`
      SELECT id, location_id::text, auth_provider, status, access_expires_at, refresh_expires_at,
             reauth_at, pending_expires_at
        FROM social_grants`;
    const accounts = await system.$queryRaw<{ location_id: string }[]>`
      SELECT id, location_id::text, status, grant_id FROM social_accounts`;
    for (const rows of [grants, accounts]) {
      expect(rows.map((r) => r.location_id)).toEqual(
        expect.arrayContaining([a1.locationId, a2.locationId, b1.locationId]),
      );
    }
  });

  type Attempt = (db: PrismaClient) => Promise<unknown>;
  const denied: [string, Attempt][] = [
    ['token de acesso do grant', (db) => db.$queryRaw`SELECT access_token_enc FROM social_grants`],
    ['refresh token', (db) => db.$queryRaw`SELECT refresh_token_enc FROM social_grants`],
    ['candidatos pendentes', (db) => db.$queryRaw`SELECT pending_candidates_enc FROM social_grants`],
    ['token da conta', (db) => db.$queryRaw`SELECT access_token_enc FROM social_accounts`],
    ['SELECT * do grant', (db) => db.$queryRaw`SELECT * FROM social_grants`],
    ['convites', (db) => db.$queryRaw`SELECT id FROM social_connect_invites`],
    ['claims', (db) => db.$queryRaw`SELECT account_id FROM social_account_claims`],
    ['avisos', (db) => db.$queryRaw`SELECT account_id FROM social_account_notices`],
    ['escrita', (db) => db.$executeRaw`UPDATE social_accounts SET status = 'DISCONNECTED'`],
  ];

  it.each(denied)('[CON-11.5] %s é negado', async (_name, attempt) => {
    await expect(attempt(system)).rejects.toThrow(PERMISSION_DENIED);
  });
});
