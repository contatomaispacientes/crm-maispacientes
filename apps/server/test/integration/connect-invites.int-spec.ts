/** Convites da sub-conta, parte autenticada (spec 01, tarefa 12) com Postgres e Redis reais. */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { hashInviteSecret, parseInviteToken } from '../../src/modules/connections/connect-invite-token';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_APP_URL, TEST_JWT_SECRET } from '../test-api';

let app: INestApplication;
let db: PrismaClient;
let ids: TenantFixture;
let manager: string;
let editor: string;

const DAY = 86_400_000;
const bearer = (userId: string, agencyRole = 'MEMBER') =>
  `Bearer ${new JwtService().sign(
    { sub: userId, agencyId: ids.agencyA, agencyRole, scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  )}`;
const api = (userId = manager, locationId = ids.locationA1) => {
  const server = request(app.getHttpServer());
  const base = `/api/v1/locations/${locationId}/connect-invites`;
  const auth = bearer(userId);
  return {
    create: (body: object) => server.post(base).set('Authorization', auth).send(body),
    list: (query = '') => server.get(`${base}${query}`).set('Authorization', auth),
    revoke: (inviteId: string) => server.post(`${base}/${inviteId}/revoke`).set('Authorization', auth),
  };
};

const seedInvite = (data: { locationId?: string; expiresAt?: Date; revokedAt?: Date; createdAt?: Date }) =>
  db.socialConnectInvite.create({
    data: {
      locationId: data.locationId ?? ids.locationA1,
      tokenHash: randomUUID(),
      platforms: ['INSTAGRAM'],
      expiresAt: data.expiresAt ?? new Date(Date.now() + 7 * DAY),
      revokedAt: data.revokedAt,
      createdAt: data.createdAt,
      createdBy: manager,
    },
  });

beforeAll(async () => {
  db = superClient();
  app = await createTestApi();
});

beforeEach(async () => {
  ids = await seedTenants(db);
  manager = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  await db.locationUser.updateMany({ where: { userId: manager }, data: { role: 'MANAGER' } });
  const user = await db.user.create({
    data: {
      agencyId: ids.agencyA,
      agencyRole: 'MEMBER',
      name: 'Redatora',
      email: `${randomUUID()}@teste.local`,
    },
  });
  editor = user.id;
  await db.locationUser.create({
    data: { locationId: ids.locationA1, agencyId: ids.agencyA, userId: editor, role: 'EDITOR' },
  });
});

afterAll(async () => {
  await app.close();
  await db.$disconnect();
});

describe('[CON-09] criar convite', () => {
  it('[CON-09.1][CON-09.2] devolve o link completo uma vez; no banco só o hash do segredo', async () => {
    const res = await api().create({ platforms: ['INSTAGRAM', 'FACEBOOK'], validityDays: 10 });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const { invite, url } = res.body as { invite: { id: string }; url: string };
    expect(url.startsWith(`${TEST_APP_URL}/conectar#token=`)).toBe(true);
    const token = url.split('#token=')[1]!;
    const parts = parseInviteToken(token);
    expect(parts).toMatchObject({ agencyId: ids.agencyA, locationId: ids.locationA1 });

    const row = await db.socialConnectInvite.findUniqueOrThrow({ where: { id: invite.id } });
    expect(row.tokenHash).toBe(hashInviteSecret(parts!.secret));
    expect(JSON.stringify(row)).not.toContain(parts!.secret);
    expect(row.platforms.sort()).toEqual(['FACEBOOK', 'INSTAGRAM']);
    expect(row.createdBy).toBe(manager);

    // A lista nunca traz o link nem o hash.
    const list = await api().list();
    expect(list.status).toBe(200);
    const body = JSON.stringify(list.body);
    expect(body).not.toContain(parts!.secret);
    expect(body).not.toContain(row.tokenHash);
    expect(body).not.toContain('url');
  });

  it('[CON-09.6] validade padrão de 7 dias; a escolhida vale', async () => {
    const before = Date.now();
    const standard = await api().create({ platforms: ['TIKTOK'] });
    const thirty = await api().create({ platforms: ['TIKTOK'], validityDays: 30 });
    const days = (iso: string) => (new Date(iso).getTime() - before) / DAY;
    expect(days(standard.body.invite.expiresAt)).toBeCloseTo(7, 2);
    expect(days(thirty.body.invite.expiresAt)).toBeCloseTo(30, 2);
  });

  it.each([0, 31, 1.5])('[CON-09.7] validade %s → VALIDATION_ERROR, nada gravado', async (validityDays) => {
    const res = await api().create({ platforms: ['INSTAGRAM'], validityDays });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(await db.socialConnectInvite.count({ where: { locationId: ids.locationA1 } })).toBe(0);
  });

  it('[CON-09.1] sem rede → VALIDATION_ERROR', async () => {
    const res = await api().create({ platforms: [], validityDays: 7 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('[CON-04.5] EDITOR → 403 em criar, listar e revogar', async () => {
    const invite = await seedInvite({});
    for (const res of [
      await api(editor).create({ platforms: ['INSTAGRAM'] }),
      await api(editor).list(),
      await api(editor).revoke(invite.id),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
    expect(await db.socialConnectInvite.count({ where: { locationId: ids.locationA1 } })).toBe(1);
    expect(
      (await db.socialConnectInvite.findUniqueOrThrow({ where: { id: invite.id } })).revokedAt,
    ).toBeNull();
  });
});

describe('[CON-09.3] lista de convites', () => {
  it('[CON-09.3] estados ACTIVE, EXPIRED e REVOKED, criador e contas conectadas, mais recentes primeiro', async () => {
    const t = Date.now();
    const active = await seedInvite({ createdAt: new Date(t - 1000) });
    const expired = await seedInvite({ createdAt: new Date(t - 2000), expiresAt: new Date(t - 1000) });
    const revoked = await seedInvite({ createdAt: new Date(t - 3000), revokedAt: new Date(t - 500) });
    await seedInvite({ locationId: ids.locationA2 });
    for (const name of ['Página 1', 'Página 2']) {
      await db.socialAccount.create({
        data: {
          locationId: ids.locationA1,
          platform: 'INSTAGRAM',
          authProvider: 'META_INSTAGRAM',
          type: 'INSTAGRAM_BUSINESS',
          externalId: randomUUID(),
          name,
          status: 'DISCONNECTED',
          statusChangedAt: new Date(),
          connectedAt: new Date(),
          connectedViaInviteId: active.id,
        },
      });
    }

    const res = await api().list();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ page: 1, pageSize: 20, total: 3 });
    expect(res.body.items).toEqual([
      expect.objectContaining({ id: active.id, status: 'ACTIVE', accountsConnected: 2 }),
      expect.objectContaining({ id: expired.id, status: 'EXPIRED', accountsConnected: 0 }),
      expect.objectContaining({ id: revoked.id, status: 'REVOKED', accountsConnected: 0 }),
    ]);
    expect(res.body.items[0]).toEqual({
      id: active.id,
      platforms: ['INSTAGRAM'],
      createdBy: { name: 'Editor A' },
      createdAt: active.createdAt.toISOString(),
      expiresAt: active.expiresAt.toISOString(),
      status: 'ACTIVE',
      accountsConnected: 2,
    });
  });

  it('[CON-09.3] paginação', async () => {
    for (let i = 0; i < 3; i += 1) await seedInvite({ createdAt: new Date(Date.now() - i * 1000) });
    const res = await api().list('?page=2&pageSize=2');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ page: 2, pageSize: 2, total: 3 });
    expect(res.body.items).toHaveLength(1);
  });

  it('[CON-09.3] pageSize fora do limite → VALIDATION_ERROR', async () => {
    const res = await api().list('?pageSize=101');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('[CON-09.4] revogar', () => {
  it('[CON-09.4] revoga na hora; o segundo pedido é idempotente e não audita de novo', async () => {
    const invite = await seedInvite({});
    const first = await api().revoke(invite.id);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.status).toBe('REVOKED');
    const row = await db.socialConnectInvite.findUniqueOrThrow({ where: { id: invite.id } });
    expect(row.revokedAt).not.toBeNull();
    expect(row.revokedBy).toBe(manager);

    const second = await api().revoke(invite.id);
    expect(second.status).toBe(200);
    expect(second.body.status).toBe('REVOKED');
    const again = await db.socialConnectInvite.findUniqueOrThrow({ where: { id: invite.id } });
    expect(again.revokedAt).toEqual(row.revokedAt);
    expect(
      await db.auditLog.count({ where: { action: 'connect_invite.revoked', entityId: invite.id } }),
    ).toBe(1);
  });

  it('[CON-11.4] convite de outra sub-conta pela URL da A1 → 404, intacto', async () => {
    for (const locationId of [ids.locationA2, ids.locationB1]) {
      const other = await seedInvite({ locationId });
      const res = await api().revoke(other.id);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
      expect(
        (await db.socialConnectInvite.findUniqueOrThrow({ where: { id: other.id } })).revokedAt,
      ).toBeNull();
    }
  });

  it('[CON-11.4] convite inexistente → 404', async () => {
    const res = await api().revoke(randomUUID());
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('[CON-13] auditoria dos convites', () => {
  it('[CON-13.1][CON-13.2] criação e revogação auditadas com autor, sem o token nem o hash', async () => {
    const created = await api().create({ platforms: ['YOUTUBE'], validityDays: 3 });
    const { invite, url } = created.body as { invite: { id: string }; url: string };
    await api().revoke(invite.id);
    const token = url.split('#token=')[1]!;
    const secret = token.split('.')[2]!;
    const row = await db.socialConnectInvite.findUniqueOrThrow({ where: { id: invite.id } });

    const logs = await db.auditLog.findMany({
      where: { entity: 'connect_invite', entityId: invite.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(logs.map((l) => l.action)).toEqual(['connect_invite.created', 'connect_invite.revoked']);
    for (const log of logs) {
      expect(log).toMatchObject({ agencyId: ids.agencyA, locationId: ids.locationA1, userId: manager });
      expect(log.data).toMatchObject({ platforms: ['YOUTUBE'], actor: 'user' });
      const dump = JSON.stringify(log);
      for (const leak of [token, secret, row.tokenHash]) expect(dump).not.toContain(leak);
    }
    expect(logs[0]!.data).toMatchObject({ validityDays: 3 });
  });
});
