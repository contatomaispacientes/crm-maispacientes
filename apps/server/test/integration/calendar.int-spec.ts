/**
 * Calendário (spec 03, tarefa 5): consulta do intervalo, contagem por dia, conflitos e ids da
 * seleção, com Postgres e RLS reais. A sub-conta usa o fuso padrão, America/Sao_Paulo (UTC−3).
 */
import { randomUUID } from 'node:crypto';
import {
  type CalendarItem,
  type CalendarResponse,
  normalizeSearch,
  type PostTargetStatus,
} from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient, SocialPlatform } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { CalendarService } from '../../src/modules/posts/calendar.service';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let userId: string;
let fb: string;
let ig: string;

const MINUTE = 60_000;

async function as(role: 'MANAGER' | 'VIEWER') {
  await db.locationUser.updateMany({ where: { userId, locationId: ids.locationA1 }, data: { role } });
  const token = new JwtService().sign(
    { sub: userId, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
  const get = (path: string, query: Record<string, string>) =>
    request(app.getHttpServer())
      .get(`/api/v1/locations/${ids.locationA1}/posts${path}`)
      .set('Authorization', `Bearer ${token}`)
      .query(query);
  return {
    calendar: (query: Record<string, string>) => get('/calendar', query),
    conflicts: (query: Record<string, string>) => get('/conflicts', query),
    ids: (query: Record<string, string> = {}) => get('/ids', query),
  };
}

async function newAccount(locationId: string, platform: SocialPlatform) {
  const account = await db.socialAccount.create({
    data: {
      locationId,
      platform,
      authProvider: 'META_FACEBOOK',
      type: platform === 'FACEBOOK' ? 'FACEBOOK_PAGE' : 'INSTAGRAM_BUSINESS',
      externalId: randomUUID(),
      name: `Conta ${platform}`,
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return account.id;
}

interface SeedTarget {
  accountId: string;
  status?: PostTargetStatus;
  runAt?: Date | null;
}

/** Post direto no banco; o gatilho deriva `status` e `scheduled_at` dos destinos. */
async function seedPost(
  targets: SeedTarget[],
  { caption = 'Legenda', plannedAt = null, locationId = ids.locationA1 } = {} as {
    caption?: string;
    plannedAt?: Date | null;
    locationId?: string;
  },
) {
  const post = await db.post.create({
    data: {
      locationId,
      caption,
      searchText: normalizeSearch(caption),
      plannedAt,
      createdBy: userId,
    },
  });
  for (const t of targets) {
    const status = t.status ?? 'SCHEDULED';
    await db.postTarget.create({
      data: {
        postId: post.id,
        locationId,
        accountId: t.accountId,
        platform: t.accountId === ig ? 'INSTAGRAM' : 'FACEBOOK',
        format: 'TEXT',
        status,
        runAt:
          t.runAt === undefined ? (status === 'DRAFT' ? null : new Date('2027-03-10T15:00:00Z')) : t.runAt,
      },
    });
  }
  return post.id;
}

/** Muitos posts de uma vez (teto, desempenho), cada um com um destino agendado. */
async function seedMany(count: number, at: (i: number) => Date, locationId = ids.locationA1, accountId = fb) {
  const postIds = Array.from({ length: count }, () => randomUUID());
  await db.post.createMany({
    data: postIds.map((id, i) => ({
      id,
      locationId,
      caption: `Post ${i}`,
      searchText: `post ${i}`,
      createdBy: userId,
    })),
  });
  await db.postTarget.createMany({
    data: postIds.map((postId, i) => ({
      postId,
      locationId,
      accountId,
      platform: 'FACEBOOK' as const,
      format: 'TEXT' as const,
      status: 'SCHEDULED' as const,
      runAt: at(i),
    })),
  });
  return postIds;
}

const day = (from: string, to = from) => ({ from, to });
const idsOf = (body: CalendarResponse) => body.items.map((i) => i.id);

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  await redis.flushdb();
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
});

beforeEach(async () => {
  await redis.flushdb();
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  fb = await newAccount(ids.locationA1, 'FACEBOOK');
  ig = await newAccount(ids.locationA1, 'INSTAGRAM');
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[CMP-01] intervalo no fuso da sub-conta', () => {
  it('[CMP-01.1][CMP-01.3] o dia começa e termina na meia-noite de São Paulo; `days` conta por dia local', async () => {
    const before = await seedPost([{ accountId: fb, runAt: new Date('2027-03-10T02:59:00Z') }]);
    const first = await seedPost([{ accountId: fb, runAt: new Date('2027-03-10T03:00:00Z') }]);
    const last = await seedPost([{ accountId: ig, runAt: new Date('2027-03-11T02:59:00Z') }]);
    const after = await seedPost([{ accountId: ig, runAt: new Date('2027-03-11T03:00:00Z') }]);

    const res = await (await as('MANAGER')).calendar(day('2027-03-10'));
    expect(res.status).toBe(200);
    const body = res.body as CalendarResponse;
    expect(body.timezone).toBe('America/Sao_Paulo');
    expect(idsOf(body)).toEqual([first, last]);
    expect(idsOf(body)).not.toContain(before);
    expect(idsOf(body)).not.toContain(after);
    expect(body.days).toEqual([{ date: '2027-03-10', count: 2 }]);
    expect(body.truncated).toBe(false);

    const two = (await (await as('MANAGER')).calendar(day('2027-03-09', '2027-03-11')))
      .body as CalendarResponse;
    expect(two.days).toEqual([
      { date: '2027-03-09', count: 1 },
      { date: '2027-03-10', count: 2 },
      { date: '2027-03-11', count: 1 },
    ]);
  });

  it('[CMP-01.2][CMP-08.1] rascunho aparece no dia pretendido e some quando apagado', async () => {
    const draft = await seedPost([{ accountId: fb, status: 'DRAFT' }], {
      caption: 'Rascunho',
      plannedAt: new Date('2027-03-10T12:00:00Z'),
    });
    const api = await as('MANAGER');
    const item = ((await api.calendar(day('2027-03-10'))).body as CalendarResponse).items[0]!;
    expect(item).toMatchObject({
      id: draft,
      status: 'DRAFT',
      at: '2027-03-10T12:00:00.000Z',
      isPlanned: true,
      captionPreview: 'Rascunho',
      reschedulable: false,
      conflict: false,
    });

    await db.post.update({ where: { id: draft }, data: { deletedAt: new Date() } });
    const after = (await api.calendar(day('2027-03-10'))).body as CalendarResponse;
    expect(after.items).toEqual([]);
    expect(after.days).toEqual([]);
  });

  it('[CMP-01.2] post todo cancelado fica no dia que tinha, sem passar por rascunho pretendido', async () => {
    const canceled = await seedPost([{ accountId: fb, status: 'CANCELED' }], {
      plannedAt: new Date('2027-03-10T15:00:00Z'),
    });
    const body = (await (await as('MANAGER')).calendar(day('2027-03-10'))).body as CalendarResponse;
    expect(body.items).toEqual([
      expect.objectContaining({
        id: canceled,
        status: 'CANCELED',
        isPlanned: false,
        at: '2027-03-10T15:00:00.000Z',
      }),
    ]);
  });

  it('[CMP-01.3] mais de 42 dias → 400 VALIDATION_ERROR', async () => {
    const res = await (await as('MANAGER')).calendar(day('2027-03-01', '2027-04-12'));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect((await (await as('MANAGER')).calendar(day('2027-03-01', '2027-04-11'))).status).toBe(200);
  });

  it('[CMP-01.3] 2.001 posts → 2.000 itens e `truncated`; `days` conta todos', async () => {
    const base = Date.parse('2027-03-10T12:00:00Z');
    await seedMany(2_001, (i) => new Date(base + (i % 600) * MINUTE));
    const body = (await (await as('MANAGER')).calendar(day('2027-03-10'))).body as CalendarResponse;
    expect(body.items).toHaveLength(2_000);
    expect(body.truncated).toBe(true);
    expect(body.days).toEqual([{ date: '2027-03-10', count: 2_001 }]);
  });

  it('[CMP-01.1] VIEWER lê o calendário', async () => {
    await seedPost([{ accountId: fb }]);
    const res = await (await as('VIEWER')).calendar(day('2027-03-10'));
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
  });
});

describe('[CMP-03] filtros', () => {
  it('[CMP-03.1][CMP-03.2][CMP-02.4] status, contas, rede e busca, também na contagem por dia', async () => {
    const scheduledFb = await seedPost([{ accountId: fb }], { caption: 'Promoção de verão' });
    const scheduledIg = await seedPost([{ accountId: ig }], { caption: 'Dica do dia' });
    const draft = await seedPost([{ accountId: fb, status: 'DRAFT' }], {
      caption: 'Rascunho de verão',
      plannedAt: new Date('2027-03-10T18:00:00Z'),
    });
    const api = await as('MANAGER');
    const query = async (extra: Record<string, string>) => {
      const body = (await api.calendar({ ...day('2027-03-10'), ...extra })).body as CalendarResponse;
      expect(body.days.reduce((sum, d) => sum + d.count, 0)).toBe(body.items.length);
      return idsOf(body).sort();
    };
    expect(await query({ status: 'SCHEDULED' })).toEqual([scheduledFb, scheduledIg].sort());
    expect(await query({ status: 'DRAFT,SCHEDULED' })).toHaveLength(3);
    expect(await query({ accountIds: ig })).toEqual([scheduledIg]);
    expect(await query({ accountIds: `${fb},${ig}` })).toHaveLength(3);
    expect(await query({ platform: 'FACEBOOK' })).toEqual([scheduledFb, draft].sort());
    expect(await query({ q: 'verao' })).toEqual([scheduledFb, draft].sort());
  });
});

describe('[CMP-02.5] conflitos', () => {
  const at = (hhmm: string) => new Date(`2027-03-10T${hhmm}:00Z`);
  const flags = (body: CalendarResponse) => Object.fromEntries(body.items.map((i) => [i.id, i.conflict]));

  it('[CMP-02.5] a 59 min marca os dois posts; a 60 min não', async () => {
    const a = await seedPost([{ accountId: fb, runAt: at('12:00') }]);
    const b = await seedPost([{ accountId: fb, runAt: at('12:59') }]);
    const c = await seedPost([{ accountId: fb, runAt: at('13:59') }]);
    const otherAccount = await seedPost([{ accountId: ig, runAt: at('12:30') }]);
    const body = (await (await as('MANAGER')).calendar(day('2027-03-10'))).body as CalendarResponse;
    expect(flags(body)).toEqual({ [a]: true, [b]: true, [c]: false, [otherAccount]: false });
  });

  it('[CMP-02.5] post escondido pelo filtro ainda conflita', async () => {
    const visible = await seedPost([{ accountId: fb, runAt: at('12:00') }], { caption: 'Visível' });
    await seedPost([{ accountId: fb, runAt: at('12:30') }], { caption: 'Escondido' });
    const body = (await (await as('MANAGER')).calendar({ ...day('2027-03-10'), q: 'visivel' }))
      .body as CalendarResponse;
    expect(flags(body)).toEqual({ [visible]: true });
  });

  it('[CMP-02.5] cancelado, rascunho e falho não conflitam', async () => {
    const scheduled = await seedPost([{ accountId: fb, runAt: at('12:00') }]);
    for (const status of ['CANCELED', 'FAILED'] as const) {
      await seedPost([{ accountId: fb, status, runAt: at('12:10') }]);
    }
    await seedPost([{ accountId: fb, status: 'DRAFT' }], { plannedAt: at('12:20') });
    const body = (await (await as('MANAGER')).calendar(day('2027-03-10'))).body as CalendarResponse;
    expect(body.items.find((i) => i.id === scheduled)!.conflict).toBe(false);
  });

  it('[CMP-02.5] vizinho fora do intervalo (até 60 min antes do início) também conflita', async () => {
    // 02:50 UTC é 23:50 do dia 9 em São Paulo; 03:20 UTC é 00:20 do dia 10.
    await seedPost([{ accountId: fb, runAt: new Date('2027-03-10T02:50:00Z') }]);
    const inside = await seedPost([{ accountId: fb, runAt: new Date('2027-03-10T03:20:00Z') }]);
    const body = (await (await as('MANAGER')).calendar(day('2027-03-10'))).body as CalendarResponse;
    expect(flags(body)).toEqual({ [inside]: true });
  });

  it('[CMP-02.5] `conflicts` do composer: contas escolhidas, menos de 60 min, sem o próprio post', async () => {
    const own = await seedPost([{ accountId: fb, runAt: at('12:00') }], { caption: 'Próprio' });
    const near = await seedPost([{ accountId: fb, runAt: at('12:40') }], { caption: 'Perto' });
    await seedPost([{ accountId: fb, runAt: at('13:00') }], { caption: 'A 60 min' });
    await seedPost([{ accountId: ig, runAt: at('12:10') }], { caption: 'Outra conta' });

    const res = await (
      await as('MANAGER')
    ).conflicts({
      at: '2027-03-10T12:00:00Z',
      accountIds: fb,
      excludePostId: own,
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { postId: near, accountId: fb, at: '2027-03-10T12:40:00.000Z', captionPreview: 'Perto' },
    ]);
  });
});

describe('[CMP-02.1] estado dos itens', () => {
  it('[CMP-02.1][CMP-02.2] destinos com status e motivo; `reschedulable` falso com destino QUEUED', async () => {
    const queued = await seedPost([
      { accountId: fb, status: 'SCHEDULED' },
      { accountId: ig, status: 'QUEUED' },
    ]);
    const onHold = await seedPost([{ accountId: fb, status: 'ON_HOLD' }]);
    await db.postTarget.updateMany({
      where: { postId: onHold },
      data: { holdReason: 'ACCOUNT_NEEDS_REAUTH' },
    });
    const body = (await (await as('MANAGER')).calendar(day('2027-03-10'))).body as CalendarResponse;
    const item = (id: string) => body.items.find((i) => i.id === id) as CalendarItem;

    expect(item(queued).reschedulable).toBe(false);
    expect(item(queued).targets.map((t) => [t.accountId, t.platform, t.status])).toEqual([
      [fb, 'FACEBOOK', 'SCHEDULED'],
      [ig, 'INSTAGRAM', 'QUEUED'],
    ]);
    expect(item(onHold)).toMatchObject({ reschedulable: true, status: 'ON_HOLD' });
    expect(item(onHold).targets[0]).toMatchObject({ status: 'ON_HOLD', holdReason: 'ACCOUNT_NEEDS_REAUTH' });
  });
});

describe('[CMP-10.1] ids da seleção', () => {
  it('[CMP-10.1][CMP-10.5] 600 posts → 501 ids e `total` 600; filtros da lista valem', async () => {
    const base = Date.parse('2027-03-10T12:00:00Z');
    await seedMany(600, (i) => new Date(base + i * MINUTE));
    const api = await as('MANAGER');
    const res = await api.ids();
    expect(res.status).toBe(200);
    expect(res.body.ids).toHaveLength(501);
    expect(new Set(res.body.ids).size).toBe(501);
    expect(res.body.total).toBe(600);
    expect((await api.ids({ q: 'post 599' })).body).toMatchObject({ total: 1 });
    expect((await api.ids({ accountIds: ig })).body).toEqual({ ids: [], total: 0 });
  });
});

describe('[CMP-NF4] isolamento', () => {
  it('[CMP-NF4] A não vê itens, contagens, conflitos nem ids de outra sub-conta', async () => {
    const otherFb = await newAccount(ids.locationA2, 'FACEBOOK');
    await seedPost([{ accountId: otherFb, runAt: new Date('2027-03-10T12:00:00Z') }], {
      locationId: ids.locationA2,
      caption: 'Da outra sub-conta',
    });
    await seedPost([{ accountId: otherFb, runAt: new Date('2027-03-10T12:10:00Z') }], {
      locationId: ids.locationA2,
    });
    const own = await seedPost([{ accountId: fb, runAt: new Date('2027-03-10T12:05:00Z') }]);
    const api = await as('MANAGER');

    const body = (await api.calendar(day('2027-03-10'))).body as CalendarResponse;
    expect(body.items.map((i) => [i.id, i.conflict])).toEqual([[own, false]]);
    expect(body.days).toEqual([{ date: '2027-03-10', count: 1 }]);
    expect((await api.ids()).body).toEqual({ ids: [own], total: 1 });

    const conflicts = await api.conflicts({ at: '2027-03-10T12:00:00Z', accountIds: otherFb });
    expect(conflicts.status).toBe(200);
    expect(conflicts.body).toEqual([]);
  });
});

describe('[CMP-NF1] desempenho', () => {
  it('[CMP-NF1] um mês com 2.000 destinos em ≤ 300 ms (p95 de 20 execuções)', async () => {
    const base = Date.parse('2027-03-01T12:00:00Z');
    await seedMany(2_000, (i) => new Date(base + (i % 31) * 86_400_000 + Math.floor(i / 31) * 7 * MINUTE));
    const service = app.get(CalendarService);
    const tenant = { agencyId: ids.agencyA, locationId: ids.locationA1, userId };
    const query = { from: '2027-03-01', to: '2027-04-11' };
    // Aquece o plano e as conexões antes de medir.
    await runInTenant(tenant, () => service.query(ids.locationA1, query));

    const durations: number[] = [];
    for (let i = 0; i < 20; i++) {
      const startedAt = performance.now();
      const body = await runInTenant(tenant, () => service.query(ids.locationA1, query));
      durations.push(performance.now() - startedAt);
      expect(body.items).toHaveLength(2_000);
    }
    durations.sort((a, b) => a - b);
    const p95 = durations[Math.ceil(0.95 * durations.length) - 1]!;
    console.info(`[CMP-NF1] calendário com 2.000 destinos: p95 ${p95.toFixed(0)} ms`);
    expect(p95).toBeLessThanOrEqual(300);
  }, 120_000);
});
