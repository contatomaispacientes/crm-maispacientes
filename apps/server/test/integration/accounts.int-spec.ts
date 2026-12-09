/** Lista de contas e estado das integrações (spec 01, tarefa 8) com Postgres e Redis reais. */
import { randomUUID } from 'node:crypto';
import type { SocialAccountStatus } from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

let app: INestApplication;
let db: PrismaClient;
let ids: TenantFixture;
let viewer: string;
let editorId: string;

const DAY = 86_400_000;
const bearer = (userId: string) =>
  `Bearer ${new JwtService().sign(
    { sub: userId, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  )}`;
const get = (path: string, userId = viewer, locationId = ids.locationA1) =>
  request(app.getHttpServer())
    .get(`/api/v1/locations/${locationId}/${path}`)
    .set('Authorization', bearer(userId));

interface Seed {
  name: string;
  status?: SocialAccountStatus;
  reauthInDays?: number | null;
  reason?: 'TOKEN_REVOKED' | 'PASSWORD_CHANGED';
  locationId?: string;
  withGrant?: boolean;
}

async function seedAccount(s: Seed) {
  const locationId = s.locationId ?? ids.locationA1;
  const status = s.status ?? 'ACTIVE';
  const withGrant = s.withGrant ?? status !== 'DISCONNECTED';
  let grantId: string | null = null;
  if (withGrant) {
    grantId = randomUUID();
    await db.socialGrant.create({
      data: {
        id: grantId,
        locationId,
        authProvider: 'META_FACEBOOK',
        externalUserId: randomUUID(),
        status: 'ACTIVE',
        accessTokenEnc: 'segredo-cifrado-que-nao-pode-vazar',
        refreshTokenEnc: 'refresh-cifrado-que-nao-pode-vazar',
        scopes: [],
        createdByUserId: editorId,
        reauthAt: s.reauthInDays == null ? null : new Date(Date.now() + s.reauthInDays * DAY),
      },
    });
  }
  return db.socialAccount.create({
    data: {
      locationId,
      grantId,
      platform: 'FACEBOOK',
      authProvider: 'META_FACEBOOK',
      type: 'FACEBOOK_PAGE',
      externalId: randomUUID(),
      name: s.name,
      accessTokenEnc: 'token-da-pagina-cifrado',
      status,
      statusReason: status === 'NEEDS_REAUTH' ? (s.reason ?? 'TOKEN_REVOKED') : null,
      statusChangedAt: new Date(),
      connectedAt: new Date(),
      connectedByUserId: editorId,
    },
  });
}

beforeAll(async () => {
  db = superClient();
  app = await createTestApi();
});

beforeEach(async () => {
  ids = await seedTenants(db);
  const member = await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } });
  editorId = member.userId;
  viewer = member.userId;
  await db.locationUser.update({
    where: { locationId_userId: { locationId: ids.locationA1, userId: viewer } },
    data: { role: 'VIEWER' },
  });
});

afterAll(async () => {
  await app.close();
  await db.$disconnect();
});

describe('[CON-04] lista de contas', () => {
  it('[CON-04.1][CON-04.6] lista os três status, com desconectadas, na ordem: ação → ativas → desconectadas', async () => {
    await seedAccount({ name: 'Zeta desconectada', status: 'DISCONNECTED' });
    await seedAccount({ name: 'Beta ativa', reauthInDays: 40 });
    await seedAccount({ name: 'Alfa reconectar', status: 'NEEDS_REAUTH' });
    await seedAccount({ name: 'Alfa ativa', reauthInDays: 40 });
    const res = await get('social-accounts');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.map((a: { name: string }) => a.name)).toEqual([
      'Alfa reconectar',
      'Alfa ativa',
      'Beta ativa',
      'Zeta desconectada',
    ]);
    expect(res.body.map((a: { status: string }) => a.status)).toEqual([
      'NEEDS_REAUTH',
      'ACTIVE',
      'ACTIVE',
      'DISCONNECTED',
    ]);
    expect(res.body[0]).toMatchObject({
      platform: 'FACEBOOK',
      type: 'FACEBOOK_PAGE',
      statusReason: 'TOKEN_REVOKED',
      statusReasonLabel: expect.any(String),
      needsAttention: true,
      connectedBy: { kind: 'user', name: 'Editor A' },
    });
  });

  it('[CON-04.2][CON-04.3] validity é auto sem reauth_at e em dias com ele; ≤ 7 dias chama atenção', async () => {
    await seedAccount({ name: 'Auto', reauthInDays: null });
    await seedAccount({ name: 'Longa', reauthInDays: 40 });
    await seedAccount({ name: 'Curta', reauthInDays: 5 });
    const res = await get('social-accounts');
    const byName = Object.fromEntries(res.body.map((a: { name: string }) => [a.name, a]));
    expect(byName.Auto.validity).toEqual({ kind: 'auto' });
    expect(byName.Auto.needsAttention).toBe(false);
    expect(byName.Longa.validity).toMatchObject({ kind: 'days', days: 40 });
    expect(byName.Longa.needsAttention).toBe(false);
    expect(byName.Curta.validity).toMatchObject({ kind: 'days', days: 5 });
    expect(byName.Curta.needsAttention).toBe(true);
    expect(res.body[0].name).toBe('Curta');
  });

  it('[CON-04.1] validity é nula em DISCONNECTED, mesmo com grant antigo', async () => {
    await seedAccount({ name: 'Fora', status: 'DISCONNECTED', withGrant: true, reauthInDays: 3 });
    const res = await get('social-accounts');
    expect(res.body[0].validity).toBeNull();
    expect(res.body[0].needsAttention).toBe(false);
  });

  it('[CON-04.4] a foto vem do storage do sistema', async () => {
    const acc = await seedAccount({ name: 'Com foto' });
    await db.socialAccount.update({
      where: { id: acc.id },
      data: { avatarKey: `locations/${ids.locationA1}/social-accounts/${acc.id}/avatar` },
    });
    const res = await get('social-accounts');
    expect(res.body[0].avatarUrl).toMatch(
      new RegExp(`/locations/${ids.locationA1}/social-accounts/${acc.id}/avatar$`),
    );
  });

  it('[CON-04.5] VIEWER lê a lista', async () => {
    await seedAccount({ name: 'Qualquer' });
    expect((await get('social-accounts')).status).toBe(200);
  });

  it('[CON-11.5] a resposta não tem nenhum campo de token', async () => {
    await seedAccount({ name: 'Segura', reauthInDays: 3 });
    const list = JSON.stringify((await get('social-accounts')).body);
    const status = JSON.stringify((await get('integration-status')).body);
    for (const text of [list, status]) {
      expect(text).not.toMatch(/cifrado/);
      expect(text).not.toMatch(/"[A-Za-z]*([Tt]oken|Enc|[Ss]ecret)[A-Za-z]*":/);
    }
  });

  it('[CON-11.4] só lista contas da própria sub-conta; outra sub-conta responde 404', async () => {
    await seedAccount({ name: 'Da A1' });
    await seedAccount({ name: 'Da A2', locationId: ids.locationA2 });
    const res = await get('social-accounts');
    expect(res.body.map((a: { name: string }) => a.name)).toEqual(['Da A1']);
    expect((await get('social-accounts', viewer, ids.locationA2)).status).toBe(404);
    expect((await get('integration-status', viewer, ids.locationB1)).status).toBe(404);
  });
});

describe('[CON-12] estado das integrações', () => {
  it('[CON-12.1] conta por status e lista NEEDS_REAUTH e as que vencem em até 7 dias, com o motivo', async () => {
    await seedAccount({ name: 'Ok', reauthInDays: 30 });
    await seedAccount({ name: 'Vence', reauthInDays: 3 });
    await seedAccount({ name: 'Caiu', status: 'NEEDS_REAUTH', reason: 'PASSWORD_CHANGED' });
    await seedAccount({ name: 'Fora', status: 'DISCONNECTED' });
    const res = await get('integration-status');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.counts).toEqual({ ACTIVE: 2, NEEDS_REAUTH: 1, DISCONNECTED: 1 });
    expect(res.body.actionRequired).toHaveLength(2);
    expect(res.body.actionRequired).toContainEqual(
      expect.objectContaining({
        name: 'Caiu',
        kind: 'NEEDS_REAUTH',
        reasonLabel: 'A senha da conta foi trocada',
      }),
    );
    expect(res.body.actionRequired).toContainEqual(
      expect.objectContaining({ name: 'Vence', kind: 'EXPIRING', daysLeft: 3 }),
    );
  });

  it('[CON-12.2] a mudança de status aparece no pedido seguinte', async () => {
    const acc = await seedAccount({ name: 'Muda', reauthInDays: 30 });
    expect((await get('integration-status')).body.counts.ACTIVE).toBe(1);
    await db.socialAccount.update({
      where: { id: acc.id },
      data: { status: 'NEEDS_REAUTH', statusReason: 'TOKEN_EXPIRED' },
    });
    const after = (await get('integration-status')).body;
    expect(after.counts).toEqual({ ACTIVE: 0, NEEDS_REAUTH: 1, DISCONNECTED: 0 });
    expect(after.actionRequired[0]).toMatchObject({ kind: 'NEEDS_REAUTH' });
  });

  it('[CON-12.1] sem contas, zera tudo', async () => {
    const res = await get('integration-status');
    expect(res.body).toEqual({ counts: { ACTIVE: 0, NEEDS_REAUTH: 0, DISCONNECTED: 0 }, actionRequired: [] });
  });
});
