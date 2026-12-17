/** Agendar e publicar agora (spec 02, tarefa 5), com Postgres e RLS reais. */
import { randomUUID } from 'node:crypto';
import { POST_RULES, type PostDetail, type PostTargetStatus } from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { PrismaClient, SocialPlatform } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { PostDispatcher } from '../../src/modules/posts/post-dispatcher';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let userId: string;
let accounts: Record<SocialPlatform, string>;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

type Role = 'MANAGER' | 'EDITOR' | 'VIEWER';

async function as(role: Role) {
  await db.locationUser.updateMany({ where: { userId, locationId: ids.locationA1 }, data: { role } });
  const token = new JwtService().sign(
    { sub: userId, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
  const call = (method: 'get' | 'post' | 'patch', path: string) => {
    const agent = request(app.getHttpServer());
    return agent[method](`/api/v1/locations/${ids.locationA1}/posts${path}`).set(
      'Authorization',
      `Bearer ${token}`,
    );
  };
  return {
    create: (body: object) => call('post', '').send(body),
    update: (id: string, body: object) => call('patch', `/${id}`).send(body),
    schedule: (id: string, body: object) => call('post', `/${id}/schedule`).send(body),
    get: (id: string) => call('get', `/${id}`),
  };
}

async function newAccount(platform: SocialPlatform) {
  const shape = {
    FACEBOOK: ['META_FACEBOOK', 'FACEBOOK_PAGE'],
    INSTAGRAM: ['META_FACEBOOK', 'INSTAGRAM_BUSINESS'],
    TIKTOK: ['TIKTOK', 'TIKTOK_PROFILE'],
    YOUTUBE: ['GOOGLE', 'YOUTUBE_CHANNEL'],
  } as const;
  const [authProvider, type] = shape[platform];
  const account = await db.socialAccount.create({
    data: {
      locationId: ids.locationA1,
      platform,
      authProvider,
      type,
      externalId: randomUUID(),
      name: `Conta ${platform}`,
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return account.id;
}

const FORMAT: Record<SocialPlatform, string> = {
  FACEBOOK: 'TEXT',
  INSTAGRAM: 'PHOTO',
  TIKTOK: 'VIDEO',
  YOUTUBE: 'VIDEO',
};

/** Post direto no banco, com destinos no estado pedido. */
async function seedPost(
  targets: {
    platform: SocialPlatform;
    status: PostTargetStatus;
    runAt?: Date | null;
    holdReason?: 'OVERDUE';
    format?: 'PHOTO';
  }[],
  caption = 'Legenda do post',
) {
  const post = await db.post.create({ data: { locationId: ids.locationA1, caption, createdBy: userId } });
  // O Instagram precisa da foto; o texto do Facebook não aceita mídia.
  if (targets.some((t) => t.platform === 'INSTAGRAM')) {
    await db.postMedia.create({
      data: { postId: post.id, locationId: ids.locationA1, assetId: ids.assetA1, position: 0 },
    });
  }
  const rows = [];
  for (const { platform, status, runAt, holdReason, format } of targets) {
    rows.push(
      await db.postTarget.create({
        data: {
          postId: post.id,
          locationId: ids.locationA1,
          accountId: accounts[platform],
          platform,
          format: format ?? (FORMAT[platform] as 'TEXT'),
          status,
          holdReason,
          runAt: runAt === undefined ? (status === 'DRAFT' ? null : new Date(Date.now() + DAY)) : runAt,
        },
      }),
    );
  }
  return { postId: post.id, targets: rows };
}

const targetsOf = (postId: string) =>
  db.postTarget.findMany({ where: { postId }, orderBy: { createdAt: 'asc' } });

const logs = (action: string) =>
  db.auditLog.findMany({ where: { agencyId: ids.agencyA, action }, orderBy: { createdAt: 'asc' } });

const minuteFromNow = (minutes: number) => {
  const at = new Date(Date.now() + minutes * MINUTE);
  at.setUTCSeconds(0, 0);
  return at;
};

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  await redis.flushdb();
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await redis.flushdb();
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  await db.asset.updateMany({ where: { id: { in: [ids.assetA1, ids.assetA2] } }, data: { status: 'READY' } });
  accounts = {
    FACEBOOK: await newAccount('FACEBOOK'),
    INSTAGRAM: await newAccount('INSTAGRAM'),
    TIKTOK: await newAccount('TIKTOK'),
    YOUTUBE: await newAccount('YOUTUBE'),
  };
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[AGE-03] agendar', () => {
  it('[AGE-03.1] horário com fuso vira instante UTC truncado ao minuto; destinos SCHEDULED', async () => {
    const { postId } = await seedPost([
      { platform: 'FACEBOOK', status: 'DRAFT', format: 'PHOTO' },
      { platform: 'INSTAGRAM', status: 'DRAFT' },
    ]);
    const res = await (await as('MANAGER')).schedule(postId, { at: '2027-05-10T12:00:42-03:00' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const post = res.body as PostDetail;
    expect(post).toMatchObject({ status: 'SCHEDULED', scheduledAt: '2027-05-10T15:00:00.000Z' });
    expect(post.targets.map((t) => [t.status, t.runAt])).toEqual([
      ['SCHEDULED', '2027-05-10T15:00:00.000Z'],
      ['SCHEDULED', '2027-05-10T15:00:00.000Z'],
    ]);
    const [log] = await logs('post.scheduled');
    expect(log).toMatchObject({
      entityId: postId,
      userId,
      locationId: ids.locationA1,
      data: { at: '2027-05-10T15:00:00.000Z' },
    });
    // A ordem dos ids não é contrato: os destinos foram criados no mesmo instante.
    expect([...(log!.data as { targetIds: string[] }).targetIds].sort()).toEqual(
      post.targets.map((t) => t.id).sort(),
    );
    expect(JSON.stringify(log!.data)).not.toContain('Legenda');
  });

  it('[AGE-03.1][AGE-12.1] reagendar destino retido limpa o motivo e registra post.rescheduled', async () => {
    const { postId } = await seedPost([
      {
        platform: 'FACEBOOK',
        status: 'ON_HOLD',
        runAt: new Date(Date.now() - 2 * DAY),
        holdReason: 'OVERDUE',
      },
    ]);
    await db.postTarget.updateMany({ where: { postId }, data: { autoRetries: 3 } });
    const at = minuteFromNow(120);
    const res = await (await as('MANAGER')).schedule(postId, { at: at.toISOString() });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [row] = await targetsOf(postId);
    expect(row).toMatchObject({ status: 'SCHEDULED', runAt: at, holdReason: null, autoRetries: 0 });
    expect(await logs('post.rescheduled')).toHaveLength(1);
    expect(await logs('post.scheduled')).toHaveLength(0);
  });

  it('[AGE-03.2] SCHEDULE_IN_PAST e SCHEDULE_TOO_FAR nos limites (com 60 s de folga)', async () => {
    const api = await as('MANAGER');
    const { postId } = await seedPost([{ platform: 'FACEBOOK', status: 'DRAFT' }]);

    const past = await api.schedule(postId, { at: new Date(Date.now() - 2 * MINUTE).toISOString() });
    expect(past.status).toBe(422);
    expect(past.body.error.code).toBe('SCHEDULE_IN_PAST');
    const far = await api.schedule(postId, {
      at: new Date(Date.now() + 365 * DAY + 2 * MINUTE).toISOString(),
    });
    expect(far.status).toBe(422);
    expect(far.body.error.code).toBe('SCHEDULE_TOO_FAR');
    expect((await targetsOf(postId))[0]).toMatchObject({ status: 'DRAFT', runAt: null });

    // Relógio do navegador 30 s atrasado: ainda aceito. Sem despacho imediato, para reagendar em seguida.
    vi.spyOn(app.get(PostDispatcher), 'kick').mockResolvedValue();
    const skew = await api.schedule(postId, { at: new Date(Date.now() - 30_000).toISOString() });
    expect(skew.status, JSON.stringify(skew.body)).toBe(200);
    const limit = await api.schedule(postId, {
      at: new Date(Date.now() + 365 * DAY - 2 * MINUTE).toISOString(),
    });
    expect(limit.status, JSON.stringify(limit.body)).toBe(200);
  });

  it('[AGE-03.3] conta que não está ACTIVE → 409 ACCOUNT_NOT_ACTIVE com details.accounts; nada muda', async () => {
    const { postId } = await seedPost([
      { platform: 'FACEBOOK', status: 'DRAFT' },
      { platform: 'INSTAGRAM', status: 'DRAFT' },
    ]);
    await db.socialAccount.update({
      where: { id: accounts.INSTAGRAM },
      data: { status: 'NEEDS_REAUTH', statusReason: 'TOKEN_REVOKED' },
    });
    const res = await (await as('MANAGER')).schedule(postId, { at: minuteFromNow(60).toISOString() });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'ACCOUNT_NOT_ACTIVE',
      details: {
        accounts: [{ accountId: accounts.INSTAGRAM, name: 'Conta INSTAGRAM', status: 'NEEDS_REAUTH' }],
      },
    });
    expect((await targetsOf(postId)).map((t) => t.status)).toEqual(['DRAFT', 'DRAFT']);
  });

  it('[AGE-02.1][AGE-02.2] destino que não cabe → 422 POST_VALIDATION_FAILED por destino; nenhum é agendado', async () => {
    const { postId, targets } = await seedPost([
      { platform: 'FACEBOOK', status: 'DRAFT' },
      { platform: 'YOUTUBE', status: 'DRAFT' },
    ]);
    const res = await (await as('MANAGER')).schedule(postId, { at: minuteFromNow(60).toISOString() });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('POST_VALIDATION_FAILED');
    const problems = res.body.error.details.targets as Array<{
      accountId: string;
      targetId: string;
      issues: Array<{ code: string; field: string; message: string }>;
    }>;
    expect(problems.map((p) => [p.accountId, p.targetId])).toEqual([[accounts.YOUTUBE, targets[1]!.id]]);
    // A foto não é vídeo, e faltam título, privacidade e "feito para crianças".
    expect(problems[0]!.issues.map((i) => i.field)).toEqual(
      expect.arrayContaining(['options.title', 'options.privacy', 'options.madeForKids']),
    );
    expect(problems[0]!.issues.every((i) => i.message.length > 0)).toBe(true);
    expect((await targetsOf(postId)).map((t) => t.status)).toEqual(['DRAFT', 'DRAFT']);
    expect(await logs('post.scheduled')).toHaveLength(0);
  });

  it('[AGE-NF5][AGE-02.2] limite de publicações do Instagram nas 24 h anteriores → DAILY_LIMIT; um a menos agenda', async () => {
    const limit = POST_RULES.INSTAGRAM.PHOTO!.dailyLimit!;
    const at = minuteFromNow(24 * 60);
    const postIds = Array.from({ length: limit }, () => randomUUID());
    await db.post.createMany({
      data: postIds.map((id) => ({ id, locationId: ids.locationA1, caption: 'x', createdBy: userId })),
    });
    await db.postTarget.createMany({
      data: postIds.map((postId, i) => ({
        postId,
        locationId: ids.locationA1,
        accountId: accounts.INSTAGRAM,
        platform: 'INSTAGRAM' as const,
        format: 'PHOTO' as const,
        // Do limite aberto (at - 24 h, exclusive) até o próprio horário, com um já publicado.
        status: i === 0 ? ('PUBLISHED' as const) : ('SCHEDULED' as const),
        runAt: new Date(at.getTime() - DAY + MINUTE + i * Math.floor((DAY - MINUTE) / limit)),
      })),
    });
    const { postId } = await seedPost([{ platform: 'INSTAGRAM', status: 'DRAFT' }]);
    const api = await as('MANAGER');

    const full = await api.schedule(postId, { at: at.toISOString() });
    expect(full.status).toBe(422);
    expect(full.body.error.details.targets[0].issues).toEqual([
      expect.objectContaining({ code: 'DAILY_LIMIT', field: 'schedule' }),
    ]);

    // Um destino cancelado sai da conta.
    await db.postTarget.updateMany({
      where: { postId: postIds[Math.floor(limit / 2)] },
      data: { status: 'CANCELED' },
    });
    const ok = await api.schedule(postId, { at: at.toISOString() });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('[AGE-04.2] destino em publicação → 409 POST_LOCKED; nada muda', async () => {
    const { postId, targets } = await seedPost([
      { platform: 'FACEBOOK', status: 'DRAFT' },
      { platform: 'INSTAGRAM', status: 'PUBLISHING' },
    ]);
    const res = await (await as('MANAGER')).schedule(postId, { at: minuteFromNow(60).toISOString() });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'POST_LOCKED',
      details: { targets: [{ targetId: targets[1]!.id, status: 'PUBLISHING' }] },
    });
    expect((await targetsOf(postId))[0]!.status).toBe('DRAFT');
  });

  it('[AGE-03.4] publicar agora: horário do pedido e despacho imediato', async () => {
    const kick = vi.spyOn(app.get(PostDispatcher), 'kick');
    const { postId, targets } = await seedPost([{ platform: 'FACEBOOK', status: 'DRAFT' }]);
    const before = Date.now();
    const res = await (await as('MANAGER')).schedule(postId, { now: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [row] = await targetsOf(postId);
    // Reservado na hora pelo kick (Regra 2.6), sem esperar o ciclo do scheduler.
    expect(row).toMatchObject({ status: 'QUEUED', attempt: 1 });
    expect(row!.runAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(row!.runAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(kick).toHaveBeenCalledWith(ids.locationA1, [targets[0]!.id]);
  });

  it('[AGE-03.1] horário distante não chama o despacho imediato', async () => {
    const kick = vi.spyOn(app.get(PostDispatcher), 'kick');
    const { postId } = await seedPost([{ platform: 'FACEBOOK', status: 'DRAFT' }]);
    const res = await (await as('MANAGER')).schedule(postId, { at: minuteFromNow(60).toISOString() });
    expect(res.status).toBe(200);
    expect(kick).not.toHaveBeenCalled();
  });

  it('[AGE-03.5] EDITOR e VIEWER recebem 403 ao agendar e publicar agora', async () => {
    const { postId } = await seedPost([{ platform: 'FACEBOOK', status: 'DRAFT' }]);
    for (const role of ['EDITOR', 'VIEWER'] as const) {
      const api = await as(role);
      for (const body of [{ now: true }, { at: minuteFromNow(60).toISOString() }]) {
        const res = await api.schedule(postId, body);
        expect(res.status, `${role} ${JSON.stringify(body)}`).toBe(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
      }
    }
    const editor = await as('EDITOR');
    // Outros arquivos usam a mesma legenda no banco compartilhado: compara antes e depois.
    const before = await db.post.count({ where: { caption: 'Agendado' } });
    const created = await editor.create({
      caption: 'Agendado',
      targets: [{ accountId: accounts.FACEBOOK, format: 'TEXT' }],
      schedule: { now: true },
    });
    expect(created.status).toBe(403);
    expect(await db.post.count({ where: { caption: 'Agendado' } })).toBe(before);
    expect((await targetsOf(postId))[0]!.status).toBe('DRAFT');
  });
});

describe('[AGE-03] criar já agendado', () => {
  it('[AGE-03.1][AGE-12.1] cria e agenda na mesma transação', async () => {
    const at = minuteFromNow(90);
    const res = await (
      await as('MANAGER')
    ).create({
      caption: 'Post do dia',
      targets: [{ accountId: accounts.FACEBOOK, format: 'TEXT' }],
      schedule: { at: at.toISOString() },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ status: 'SCHEDULED', scheduledAt: at.toISOString() });
    expect((await logs('post.created')).length).toBe(1);
    expect((await logs('post.scheduled')).length).toBe(1);
  });

  it('[AGE-02.2] destino que não cabe → 422 e o post não é criado', async () => {
    const res = await (
      await as('MANAGER')
    ).create({
      caption: 'Sem vídeo',
      targets: [{ accountId: accounts.YOUTUBE, format: 'VIDEO' }],
      schedule: { at: minuteFromNow(90).toISOString() },
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('POST_VALIDATION_FAILED');
    expect(await db.post.count({ where: { caption: 'Sem vídeo' } })).toBe(0);
    expect(await logs('post.created')).toHaveLength(0);
  });
});

describe('[AGE-04.1] editar post agendado revalida', () => {
  it('[AGE-04.1][AGE-02.2] legenda que deixa de caber → 422 e nada gravado', async () => {
    const { postId } = await seedPost([{ platform: 'INSTAGRAM', status: 'SCHEDULED' }]);
    const res = await (await as('MANAGER')).update(postId, { version: 1, caption: 'a'.repeat(2201) });
    expect(res.status).toBe(422);
    expect(res.body.error.details.targets[0].issues).toEqual([
      expect.objectContaining({ code: 'CAPTION_TOO_LONG', field: 'caption' }),
    ]);
    const post = await db.post.findUniqueOrThrow({ where: { id: postId } });
    expect(post).toMatchObject({ caption: 'Legenda do post', version: 1 });
  });

  it('[AGE-04.1] rascunho não é revalidado ao editar', async () => {
    const { postId } = await seedPost([{ platform: 'INSTAGRAM', status: 'DRAFT' }]);
    const res = await (await as('MANAGER')).update(postId, { version: 1, caption: 'a'.repeat(2201) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  it('[AGE-03.3] destino novo num post agendado exige conta ACTIVE', async () => {
    const { postId } = await seedPost([{ platform: 'FACEBOOK', status: 'SCHEDULED' }]);
    await db.socialAccount.update({ where: { id: accounts.INSTAGRAM }, data: { status: 'DISCONNECTED' } });
    const res = await (
      await as('MANAGER')
    ).update(postId, {
      version: 1,
      targets: [
        { accountId: accounts.FACEBOOK, format: 'TEXT' },
        { accountId: accounts.INSTAGRAM, format: 'PHOTO' },
      ],
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ACCOUNT_NOT_ACTIVE');
    expect(await targetsOf(postId)).toHaveLength(1);
  });
});
