/**
 * Schema da spec 08 (data-model.md, "Tabelas da spec 08"): eventos de aprovação e links do cliente
 * isolados por RLS, presos a posts e links da mesma sub-conta, CHECKs, padrões das colunas novas e
 * o que o crm_system consegue ler.
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { AppPrismaService } from '../../src/prisma/app-prisma.service';
import { rawClient, seedTenants, superClient, type TenantFixture } from '../db';

interface Scope {
  agencyId: string;
  locationId: string;
  userId: string;
  postId: string;
  linkId: string;
  eventId: string;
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
const FK = /foreign key/i;
const DAY = (date: string) => new Date(`${date}T00:00:00Z`);

const linkData = (s: Pick<Scope, 'locationId' | 'userId'>, extra: Record<string, unknown> = {}) => ({
  locationId: s.locationId,
  tokenHash: createHash('sha256').update(randomUUID()).digest('hex'),
  tokenHint: 'abcd',
  clientName: 'Dra. Ana',
  fromDate: DAY('2027-01-01'),
  toDate: DAY('2027-01-31'),
  expiresAt: new Date(Date.now() + 7 * 86_400_000),
  createdBy: s.userId,
  ...extra,
});

const eventData = (
  s: Pick<Scope, 'locationId' | 'userId' | 'postId'>,
  extra: Record<string, unknown> = {},
) => ({
  postId: s.postId,
  locationId: s.locationId,
  action: 'SUBMIT' as const,
  fromStatus: 'NONE' as const,
  toStatus: 'PENDING_INTERNAL' as const,
  postVersion: 1,
  userId: s.userId,
  ...extra,
});

async function seedScope(agencyId: string, locationId: string): Promise<Scope> {
  const { id: userId } = await su.user.findFirstOrThrow({ where: { agencyId } });
  const { id: postId } = await su.post.create({
    data: { locationId, caption: 'Legenda', createdBy: userId },
  });
  const base = { locationId, userId, postId };
  const { id: linkId } = await su.approvalLink.create({ data: linkData(base) });
  const { id: eventId } = await su.postApprovalEvent.create({ data: eventData(base) });
  return { agencyId, locationId, userId, postId, linkId, eventId };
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

describe('[APR-01.1] colunas novas', () => {
  it('[APR-01.1] sub-conta nasce sem aprovação e post nasce com status NONE', async () => {
    const location = await su.location.findUniqueOrThrow({ where: { id: a1.locationId } });
    const post = await su.post.findUniqueOrThrow({ where: { id: a1.postId } });
    expect(location.approvalMode).toBe('NONE');
    expect(post).toMatchObject({ approvalStatus: 'NONE', approvedVersion: null });
  });

  it('[APR-05.1] destino aceita o motivo de retenção APPROVAL_PENDING', async () => {
    const rows = await su.$queryRaw<{ v: string }[]>`SELECT 'APPROVAL_PENDING'::post_hold_reason::text AS v`;
    expect(rows[0]?.v).toBe('APPROVAL_PENDING');
  });

  it('[APR-01.1] modo e status só aceitam os valores dos enums; versão aprovada positiva', async () => {
    await expect(
      su.$executeRaw`UPDATE locations SET approval_mode = 'ALL' WHERE id = ${a1.locationId}::uuid`,
    ).rejects.toThrow(/invalid input value/i);
    await expect(su.post.update({ where: { id: a1.postId }, data: { approvedVersion: 0 } })).rejects.toThrow(
      CHECK,
    );
    await su.post.update({
      where: { id: a1.postId },
      data: { approvalStatus: 'APPROVED', approvedVersion: 1 },
    });
    await su.post.update({
      where: { id: a1.postId },
      data: { approvalStatus: 'NONE', approvedVersion: null },
    });
  });
});

describe('[APR-06.2] RLS de eventos e links', () => {
  const readAll = async () => [
    ...(await app.db.postApprovalEvent.findMany()).map((r) => r.locationId),
    ...(await app.db.approvalLink.findMany()).map((r) => r.locationId),
  ];

  it('[APR-06.2] a sub-conta A1 lê só os eventos e links dela', async () => {
    const seen = await inside(a1, readAll);
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(new Set(seen)).toEqual(new Set([a1.locationId]));
  });

  it('[APR-06.2] sem contexto, nenhuma linha', async () => {
    expect(await readAll()).toEqual([]);
  });

  it('[APR-06.2] A1 não cria evento nem link em A2 ou B1', async () => {
    for (const other of [a2, b1]) {
      await expect(inside(a1, () => app.db.approvalLink.create({ data: linkData(other) }))).rejects.toThrow(
        RLS,
      );
      await expect(
        inside(a1, () => app.db.postApprovalEvent.create({ data: eventData(other) })),
      ).rejects.toThrow(RLS);
    }
  });

  it('[APR-06.2] A1 não altera nem apaga evento ou link de outra sub-conta', async () => {
    const counts = await inside(a1, async () => [
      await app.db.approvalLink.updateMany({ where: { id: a2.linkId }, data: { revokedAt: new Date() } }),
      await app.db.approvalLink.deleteMany({ where: { id: b1.linkId } }),
      await app.db.postApprovalEvent.updateMany({ where: { id: a2.eventId }, data: { comment: 'x' } }),
      await app.db.postApprovalEvent.deleteMany({ where: { id: b1.eventId } }),
    ]);
    expect(counts.map((r) => r.count)).toEqual([0, 0, 0, 0]);
  });

  it('[APR-06.4] A1 grava e lê o próprio link e o evento do cliente com o link', async () => {
    const created = await inside(a1, async () => {
      const link = await app.db.approvalLink.create({ data: linkData(a1) });
      const event = await app.db.postApprovalEvent.create({
        data: eventData(a1, {
          action: 'CLIENT_APPROVE',
          fromStatus: 'PENDING_CLIENT',
          toStatus: 'APPROVED',
          userId: null,
          linkId: link.id,
        }),
      });
      return { link, event };
    });
    expect(created.link).toMatchObject({ revokedAt: null, lastViewedAt: null, clientName: 'Dra. Ana' });
    expect(created.event).toMatchObject({ userId: null, linkId: created.link.id });
  });
});

describe('[APR-06.2] presos a posts e links da mesma sub-conta', () => {
  it('[APR-06.2] evento com post ou link de outra sub-conta é recusado pela FK composta, mesmo sem RLS', async () => {
    await expect(
      su.postApprovalEvent.create({ data: eventData({ ...a1, postId: a2.postId }) }),
    ).rejects.toThrow(FK);
    await expect(
      su.postApprovalEvent.create({
        data: eventData(a1, {
          action: 'CLIENT_APPROVE',
          fromStatus: 'PENDING_CLIENT',
          toStatus: 'APPROVED',
          userId: null,
          linkId: b1.linkId,
        }),
      }),
    ).rejects.toThrow(FK);
  });

  it('[APR-02.4] apagar o post apaga o histórico; link com decisões não é apagado', async () => {
    const { id: postId } = await su.post.create({
      data: { locationId: a1.locationId, caption: 'Outro', createdBy: a1.userId },
    });
    const link = await su.approvalLink.create({ data: linkData(a1) });
    await su.postApprovalEvent.create({
      data: eventData(
        { ...a1, postId },
        {
          action: 'CLIENT_REQUEST_CHANGES',
          fromStatus: 'PENDING_CLIENT',
          toStatus: 'CHANGES_REQUESTED',
          userId: null,
          linkId: link.id,
          comment: 'Trocar a foto',
        },
      ),
    });
    await expect(su.approvalLink.delete({ where: { id: link.id } })).rejects.toThrow(FK);
    await su.post.delete({ where: { id: postId } });
    expect(await su.postApprovalEvent.count({ where: { postId } })).toBe(0);
  });
});

describe('[APR-03.1] limites das colunas', () => {
  const event = (extra: Record<string, unknown>) =>
    su.postApprovalEvent.create({ data: eventData(a1, extra) });
  const clientEvent = (extra: Record<string, unknown>) =>
    event({
      action: 'CLIENT_APPROVE',
      fromStatus: 'PENDING_CLIENT',
      toStatus: 'APPROVED',
      userId: null,
      ...extra,
    });

  it('[APR-03.5] comentário até 2.000 e obrigatório nos pedidos de ajuste', async () => {
    await expect(event({ comment: 'x'.repeat(2001) })).rejects.toThrow(CHECK);
    await event({ comment: 'x'.repeat(2000) });
    const changes = {
      action: 'REQUEST_CHANGES',
      fromStatus: 'PENDING_INTERNAL',
      toStatus: 'CHANGES_REQUESTED',
    };
    await expect(event({ ...changes, comment: null })).rejects.toThrow(CHECK);
    await expect(event({ ...changes, comment: '   ' })).rejects.toThrow(CHECK);
    await event({ ...changes, comment: 'Ajustar a legenda' });
    await expect(event({ postVersion: 0 })).rejects.toThrow(CHECK);
  });

  it('[APR-06.4] decisão do cliente tem link e não tem usuário; ação da equipe não tem link', async () => {
    await expect(clientEvent({ linkId: null })).rejects.toThrow(CHECK);
    await expect(clientEvent({ linkId: a1.linkId, userId: a1.userId })).rejects.toThrow(CHECK);
    await clientEvent({ linkId: a1.linkId });
    await expect(event({ linkId: a1.linkId })).rejects.toThrow(CHECK);
  });

  it('[APR-03.1] período de 1 a 62 dias, nome até 120 e dica de 4 caracteres', async () => {
    const link = (extra: Record<string, unknown>) => su.approvalLink.create({ data: linkData(a1, extra) });
    await expect(link({ fromDate: DAY('2027-01-02'), toDate: DAY('2027-01-01') })).rejects.toThrow(CHECK);
    await expect(link({ fromDate: DAY('2027-01-01'), toDate: DAY('2027-03-04') })).rejects.toThrow(CHECK);
    await link({ fromDate: DAY('2027-01-01'), toDate: DAY('2027-03-03') });
    await link({ fromDate: DAY('2027-01-01'), toDate: DAY('2027-01-01') });
    await expect(link({ clientName: 'x'.repeat(121) })).rejects.toThrow(CHECK);
    await expect(link({ clientName: '' })).rejects.toThrow(CHECK);
    await link({ clientName: null });
    await expect(link({ tokenHint: 'abc' })).rejects.toThrow(CHECK);
  });

  it('[APR-03.2] o hash do token é único', async () => {
    const tokenHash = createHash('sha256').update('mesmo').digest('hex');
    await su.approvalLink.create({ data: linkData(a1, { tokenHash }) });
    await expect(su.approvalLink.create({ data: linkData(a2, { tokenHash }) })).rejects.toThrow(
      /unique constraint/i,
    );
  });
});

describe('[APR-06.2] crm_system não lê nada novo', () => {
  const PERMISSION_DENIED = /permission denied/i;
  type Attempt = (db: PrismaClient) => Promise<unknown>;
  const denied: [string, Attempt][] = [
    ['eventos de aprovação', (db) => db.$queryRaw`SELECT id FROM post_approval_events`],
    ['links de aprovação', (db) => db.$queryRaw`SELECT id FROM approval_links`],
    ['hash do token', (db) => db.$queryRaw`SELECT token_hash FROM approval_links`],
    [
      'status de aprovação dos posts',
      (db) => db.$queryRaw`SELECT approval_status, approved_version FROM posts`,
    ],
    ['escrita', (db) => db.$executeRaw`UPDATE approval_links SET revoked_at = now()`],
  ];

  it.each(denied)('[APR-06.2] %s é negado', async (_name, attempt) => {
    await expect(attempt(system)).rejects.toThrow(PERMISSION_DENIED);
  });
});
