/** Posts (spec 02, tarefa 4): criar, editar, consultar, cancelar e apagar, com Postgres e RLS reais. */
import { randomUUID } from 'node:crypto';
import type { PostDetail, PostSummary, PostTargetStatus } from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { PrismaClient, SocialPlatform } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
/** MANAGER, EDITOR e VIEWER são o mesmo usuário com o vínculo trocado. */
let userId: string;
let accounts: Record<SocialPlatform, string>;
let accountA2: string;

type Role = 'MANAGER' | 'EDITOR' | 'VIEWER';

async function as(role: Role) {
  await db.locationUser.updateMany({ where: { userId, locationId: ids.locationA1 }, data: { role } });
  const token = new JwtService().sign(
    { sub: userId, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
  const call = (method: 'get' | 'post' | 'patch' | 'delete', path: string) => {
    const agent = request(app.getHttpServer());
    return agent[method](`/api/v1/locations/${ids.locationA1}/posts${path}`).set(
      'Authorization',
      `Bearer ${token}`,
    );
  };
  return {
    create: (body: object) => call('post', '').send(body),
    update: (id: string, body: object) => call('patch', `/${id}`).send(body),
    list: (query: Record<string, string | number> = {}) => call('get', '').query(query),
    get: (id: string) => call('get', `/${id}`),
    cancel: (id: string) => call('post', `/${id}/cancel`),
    remove: (id: string) => call('delete', `/${id}`),
  };
}

async function newAccount(locationId: string, platform: SocialPlatform) {
  const shape = {
    FACEBOOK: ['META_FACEBOOK', 'FACEBOOK_PAGE'],
    INSTAGRAM: ['META_FACEBOOK', 'INSTAGRAM_BUSINESS'],
    TIKTOK: ['TIKTOK', 'TIKTOK_PROFILE'],
    YOUTUBE: ['GOOGLE', 'YOUTUBE_CHANNEL'],
  } as const;
  const [authProvider, type] = shape[platform];
  const account = await db.socialAccount.create({
    data: {
      locationId,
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

/** Post criado direto no banco, com destinos no estado pedido (o que a API ainda não faz). */
async function seedPost(
  targets: { platform: SocialPlatform; status: PostTargetStatus; runAt?: Date | null }[],
  caption = 'Legenda do post',
) {
  const post = await db.post.create({ data: { locationId: ids.locationA1, caption, createdBy: userId } });
  const rows = [];
  for (const { platform, status, runAt } of targets) {
    rows.push(
      await db.postTarget.create({
        data: {
          postId: post.id,
          locationId: ids.locationA1,
          accountId: accounts[platform],
          platform,
          format: platform === 'FACEBOOK' ? 'TEXT' : 'VIDEO',
          status,
          runAt: runAt === undefined ? (status === 'DRAFT' ? null : new Date('2027-05-10T15:00:00Z')) : runAt,
        },
      }),
    );
  }
  return { postId: post.id, targets: rows };
}

const target = (platform: SocialPlatform, extra: object = {}) => ({
  accountId: accounts[platform],
  format: platform === 'FACEBOOK' ? 'TEXT' : 'VIDEO',
  ...extra,
});

const logs = () =>
  db.auditLog.findMany({ where: { agencyId: ids.agencyA, entity: 'post' }, orderBy: { createdAt: 'asc' } });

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
  await db.asset.updateMany({ where: { id: { in: [ids.assetA1, ids.assetA2] } }, data: { status: 'READY' } });
  accounts = {
    FACEBOOK: await newAccount(ids.locationA1, 'FACEBOOK'),
    INSTAGRAM: await newAccount(ids.locationA1, 'INSTAGRAM'),
    TIKTOK: await newAccount(ids.locationA1, 'TIKTOK'),
    YOUTUBE: await newAccount(ids.locationA1, 'YOUTUBE'),
  };
  accountA2 = await newAccount(ids.locationA2, 'FACEBOOK');
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[AGE-01] criar rascunho', () => {
  it('[AGE-01.4][AGE-01.1] EDITOR salva rascunho sem passar pelas regras das redes', async () => {
    const api = await as('EDITOR');
    // Instagram sem mídia e YouTube sem título não passariam na validação.
    const res = await api.create({
      caption: 'Rascunho',
      mediaAssetIds: [ids.assetA1],
      targets: [
        { accountId: accounts.INSTAGRAM, format: 'PHOTO' },
        target('YOUTUBE'),
        target('TIKTOK', { captionOverride: 'Só no TikTok', options: { privacy: 'SELF_ONLY' } }),
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const post = res.body as PostDetail;
    expect(post).toMatchObject({
      status: 'DRAFT',
      scheduledAt: null,
      version: 1,
      caption: 'Rascunho',
      mediaAssetIds: [ids.assetA1],
      thumbnailAssetId: ids.assetA1,
      createdBy: { id: userId },
    });
    expect(post.targets.map((t) => [t.platform, t.status, t.runAt, t.attempts])).toEqual([
      ['INSTAGRAM', 'DRAFT', null, 0],
      ['YOUTUBE', 'DRAFT', null, 0],
      ['TIKTOK', 'DRAFT', null, 0],
    ]);
    // As opções passam pelo schema da rede da conta, com os padrões.
    expect(post.targets[2]).toMatchObject({
      accountName: 'Conta TIKTOK',
      captionOverride: 'Só no TikTok',
      options: { privacy: 'SELF_ONLY', allowComments: true, allowDuet: false },
    });
  });

  it('[AGE-01.2] a mesma conta duas vezes → 400 DUPLICATE_TARGET', async () => {
    const res = await (await as('MANAGER')).create({ targets: [target('FACEBOOK'), target('FACEBOOK')] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('DUPLICATE_TARGET');
  });

  it('[AGE-01.2][AGE-01.3] conta ou mídia de outra sub-conta → 404, e nada é criado', async () => {
    const api = await as('MANAGER');
    const byAccount = await api.create({ targets: [{ accountId: accountA2, format: 'TEXT' }] });
    expect(byAccount.status).toBe(404);
    expect(byAccount.body.error.code).toBe('SOCIAL_ACCOUNT_NOT_FOUND');
    for (const assetId of [ids.assetA2, ids.assetB1, randomUUID()]) {
      const byAsset = await api.create({ mediaAssetIds: [assetId], targets: [target('FACEBOOK')] });
      expect(byAsset.status).toBe(404);
      expect(byAsset.body.error.code).toBe('ASSET_NOT_FOUND');
    }
    expect(await db.post.count({ where: { locationId: ids.locationA1 } })).toBe(0);
  });

  it('[AGE-01.3] mídia ainda PENDING → 409 ASSET_NOT_READY', async () => {
    await db.asset.update({ where: { id: ids.assetA1 }, data: { status: 'PENDING' } });
    const res = await (
      await as('MANAGER')
    ).create({ mediaAssetIds: [ids.assetA1], targets: [target('FACEBOOK')] });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ASSET_NOT_READY');
  });

  it('[AGE-01.1] opções de outra rede → 400 VALIDATION_ERROR', async () => {
    const res = await (
      await as('MANAGER')
    ).create({
      targets: [target('FACEBOOK', { options: { title: 'Título do YouTube' } })],
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(await db.post.count({ where: { locationId: ids.locationA1 } })).toBe(0);
  });

  it('[AGE-01.4] VIEWER não cria (403)', async () => {
    const res = await (await as('VIEWER')).create({ targets: [target('FACEBOOK')] });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });
});

describe('[AGE-04] editar', () => {
  it('[AGE-04.1] muda legenda, mídia e destinos: entra, muda e sai; a versão sobe', async () => {
    const api = await as('MANAGER');
    const created = (
      await api.create({
        caption: 'Antes',
        targets: [target('FACEBOOK'), target('TIKTOK'), target('YOUTUBE')],
      })
    ).body as PostDetail;
    const res = await api.update(created.id, {
      version: 1,
      caption: 'Depois',
      mediaAssetIds: [ids.assetA1],
      targets: [
        target('FACEBOOK', { format: 'LINK', options: { link: 'https://exemplo.com.br' } }),
        target('TIKTOK'),
        { accountId: accounts.INSTAGRAM, format: 'REEL' },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const post = res.body as PostDetail;
    expect(post).toMatchObject({
      version: 2,
      caption: 'Depois',
      mediaAssetIds: [ids.assetA1],
      status: 'DRAFT',
    });
    expect(post.targets.map((t) => [t.platform, t.format])).toEqual([
      ['FACEBOOK', 'LINK'],
      ['TIKTOK', 'VIDEO'],
      ['INSTAGRAM', 'REEL'],
    ]);
    // O rascunho tirado some de vez.
    expect(await db.postTarget.count({ where: { postId: created.id, platform: 'YOUTUBE' } })).toBe(0);
  });

  it('[AGE-04.1] versão antiga → 409 POST_VERSION_CONFLICT, nada muda', async () => {
    const api = await as('MANAGER');
    const created = (await api.create({ caption: 'Original', targets: [target('FACEBOOK')] }))
      .body as PostDetail;
    expect((await api.update(created.id, { version: 1, caption: 'Primeira' })).status).toBe(200);
    const res = await api.update(created.id, { version: 1, caption: 'Segunda' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('POST_VERSION_CONFLICT');
    expect((await db.post.findUniqueOrThrow({ where: { id: created.id } })).caption).toBe('Primeira');
  });

  it('[AGE-01.4] EDITOR edita rascunho e recebe 403 em post agendado', async () => {
    const draft = (await (await as('EDITOR')).create({ targets: [target('FACEBOOK')] })).body as PostDetail;
    const editor = await as('EDITOR');
    expect((await editor.update(draft.id, { version: 1, caption: 'Ajuste' })).status).toBe(200);

    const { postId } = await seedPost([{ platform: 'FACEBOOK', status: 'SCHEDULED' }]);
    const res = await editor.update(postId, { version: 1, caption: 'Ajuste' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('[AGE-04.1] MANAGER edita post agendado: destino tirado é cancelado e o novo entra no horário', async () => {
    const runAt = new Date('2027-05-10T15:00:00Z');
    const { postId, targets } = await seedPost([
      { platform: 'FACEBOOK', status: 'SCHEDULED', runAt },
      { platform: 'TIKTOK', status: 'ON_HOLD', runAt },
    ]);
    // O destino novo entra agendado e passa pelas regras: o Instagram precisa da foto.
    await db.postMedia.create({
      data: { postId, locationId: ids.locationA1, assetId: ids.assetA1, position: 0 },
    });
    const res = await (
      await as('MANAGER')
    ).update(postId, {
      version: 1,
      targets: [target('FACEBOOK'), target('INSTAGRAM', { format: 'PHOTO' })],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const post = res.body as PostDetail;
    expect(post.targets.map((t) => [t.platform, t.status, t.runAt])).toEqual([
      ['FACEBOOK', 'SCHEDULED', runAt.toISOString()],
      ['TIKTOK', 'CANCELED', runAt.toISOString()],
      ['INSTAGRAM', 'SCHEDULED', runAt.toISOString()],
    ]);
    expect(post).toMatchObject({ status: 'SCHEDULED', scheduledAt: runAt.toISOString(), version: 2 });
    expect(post.targets[0]!.id).toBe(targets[0]!.id);
  });

  it('[AGE-04.2] destino QUEUED bloqueia legenda, mudança e retirada dele → 409 POST_LOCKED com details.targets', async () => {
    const { postId, targets } = await seedPost([
      { platform: 'TIKTOK', status: 'QUEUED' },
      { platform: 'FACEBOOK', status: 'SCHEDULED' },
    ]);
    const queued = targets[0]!;
    // As opções salvas são as que o schema do TikTok devolve: sem mudança, o destino não conta como mexido.
    await db.postTarget.update({
      where: { id: queued.id },
      data: {
        options: {
          allowComments: true,
          allowDuet: false,
          allowStitch: false,
          brandContent: false,
          brandOrganic: false,
        },
      },
    });
    const api = await as('MANAGER');
    const expected = { targets: [{ targetId: queued.id, accountId: accounts.TIKTOK, status: 'QUEUED' }] };
    for (const body of [
      { version: 1, caption: 'Nova legenda' },
      { version: 1, mediaAssetIds: [ids.assetA1] },
      { version: 1, targets: [target('TIKTOK', { captionOverride: 'Outra' }), target('FACEBOOK')] },
      { version: 1, targets: [target('FACEBOOK')] },
    ]) {
      const res = await api.update(postId, body);
      expect(res.status, JSON.stringify(body)).toBe(409);
      expect(res.body.error).toMatchObject({ code: 'POST_LOCKED', details: expected });
    }
    expect(await db.post.findUniqueOrThrow({ where: { id: postId } })).toMatchObject({
      version: 1,
      caption: 'Legenda do post',
    });
    expect(await db.postMedia.count({ where: { postId } })).toBe(0);

    // O destino que não saiu ainda pode mudar sozinho.
    const ok = await api.update(postId, {
      version: 1,
      targets: [target('TIKTOK'), target('FACEBOOK', { captionOverride: 'Só no Facebook' })],
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('[AGE-04.1] corpo igual ao salvo não cria versão nova', async () => {
    const api = await as('MANAGER');
    const created = (await api.create({ caption: 'Igual', targets: [target('TIKTOK')] })).body as PostDetail;
    const res = await api.update(created.id, { version: 1, caption: 'Igual', targets: [target('TIKTOK')] });
    expect(res.body.version).toBe(1);
  });
});

describe('[AGE-04.4] cancelar', () => {
  it('[AGE-04.4] marca CANCELED só os que não saíram; publicado continua', async () => {
    const { postId } = await seedPost([
      { platform: 'FACEBOOK', status: 'SCHEDULED' },
      { platform: 'TIKTOK', status: 'ON_HOLD' },
      { platform: 'YOUTUBE', status: 'PUBLISHED' },
    ]);
    const res = await (await as('MANAGER')).cancel(postId);
    expect(res.status).toBe(200);
    expect((res.body as PostDetail).targets.map((t) => t.status)).toEqual([
      'CANCELED',
      'CANCELED',
      'PUBLISHED',
    ]);
    expect(res.body.status).toBe('PUBLISHED');
  });

  it('[AGE-04.2] com destino em publicação → 409 POST_LOCKED e nada muda', async () => {
    const { postId, targets } = await seedPost([
      { platform: 'FACEBOOK', status: 'SCHEDULED' },
      { platform: 'TIKTOK', status: 'PUBLISHING' },
    ]);
    const res = await (await as('MANAGER')).cancel(postId);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'POST_LOCKED',
      details: { targets: [{ targetId: targets[1]!.id, status: 'PUBLISHING' }] },
    });
    expect((await db.postTarget.findUniqueOrThrow({ where: { id: targets[0]!.id } })).status).toBe(
      'SCHEDULED',
    );
  });

  it('[AGE-04.4] EDITOR não cancela (403)', async () => {
    const { postId } = await seedPost([{ platform: 'FACEBOOK', status: 'DRAFT' }]);
    expect((await (await as('EDITOR')).cancel(postId)).status).toBe(403);
  });
});

describe('[AGE-04.5] apagar', () => {
  it('[AGE-04.5] rascunho apagado some da lista e do detalhe (404 POST_NOT_FOUND)', async () => {
    const api = await as('EDITOR');
    const created = (await api.create({ targets: [target('FACEBOOK')] })).body as PostDetail;
    expect((await api.remove(created.id)).status).toBe(204);
    expect((await api.list()).body.items).toEqual([]);
    for (const res of [
      await api.get(created.id),
      await api.update(created.id, { version: 1 }),
      await api.remove(created.id),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('POST_NOT_FOUND');
    }
    // Apagar é lógico: a linha fica para o histórico.
    expect((await db.post.findUniqueOrThrow({ where: { id: created.id } })).deletedAt).not.toBeNull();
  });

  it.each([
    ['agendado', 'SCHEDULED'],
    ['retido', 'ON_HOLD'],
    ['em publicação', 'QUEUED'],
  ] as const)('[AGE-04.5] post %s → 409 POST_NOT_DELETABLE', async (_label, status) => {
    const { postId } = await seedPost([
      { platform: 'FACEBOOK', status },
      { platform: 'TIKTOK', status: 'PUBLISHED' },
    ]);
    const res = await (await as('MANAGER')).remove(postId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('POST_NOT_DELETABLE');
  });

  it('[AGE-04.5] cancelado ou encerrado: MANAGER apaga, EDITOR recebe 403', async () => {
    const { postId } = await seedPost([
      { platform: 'FACEBOOK', status: 'CANCELED' },
      { platform: 'TIKTOK', status: 'FAILED' },
      { platform: 'YOUTUBE', status: 'PUBLISHED' },
    ]);
    expect((await (await as('EDITOR')).remove(postId)).status).toBe(403);
    expect((await (await as('MANAGER')).remove(postId)).status).toBe(204);
  });
});

describe('[AGE-11] consultar', () => {
  it('[AGE-11.1] intervalo em dias no fuso da sub-conta, ordem de horário e paginação', async () => {
    // 23:30 de 28/02 em São Paulo é 02:30 de 01/03 em UTC.
    const late = await seedPost([
      { platform: 'FACEBOOK', status: 'SCHEDULED', runAt: new Date('2027-03-01T02:30:00Z') },
    ]);
    const early = await seedPost([
      { platform: 'TIKTOK', status: 'SCHEDULED', runAt: new Date('2027-02-28T03:30:00Z') },
    ]);
    const march = await seedPost([
      { platform: 'YOUTUBE', status: 'SCHEDULED', runAt: new Date('2027-03-01T03:30:00Z') },
    ]);
    const draft = await seedPost([{ platform: 'FACEBOOK', status: 'DRAFT' }]);
    const api = await as('VIEWER');
    const idsOf = (res: request.Response) => (res.body.items as PostSummary[]).map((p) => p.id);

    expect(idsOf(await api.list({ from: '2027-02-28', to: '2027-02-28' }))).toEqual([
      early.postId,
      late.postId,
    ]);
    expect(idsOf(await api.list({ from: '2027-03-01' }))).toEqual([march.postId]);
    // Sem intervalo, rascunhos sem horário vêm por último.
    expect(idsOf(await api.list())).toEqual([early.postId, late.postId, march.postId, draft.postId]);
    const page2 = await api.list({ page: 2, pageSize: 3 });
    expect(page2.body).toMatchObject({ page: 2, pageSize: 3, total: 4 });
    expect(idsOf(page2)).toEqual([draft.postId]);
  });

  it('[AGE-11.1] filtra por status, conta e rede', async () => {
    const scheduled = await seedPost([{ platform: 'FACEBOOK', status: 'SCHEDULED' }]);
    const mixed = await seedPost([
      { platform: 'TIKTOK', status: 'PUBLISHED' },
      { platform: 'YOUTUBE', status: 'FAILED' },
    ]);
    const api = await as('VIEWER');
    const idsOf = async (query: Record<string, string>) =>
      ((await api.list(query)).body.items as PostSummary[]).map((p) => p.id);

    expect(await idsOf({ status: 'SCHEDULED' })).toEqual([scheduled.postId]);
    // Mesmo horário: desempata pelo mais recente.
    expect(await idsOf({ status: 'PARTIALLY_FAILED,SCHEDULED' })).toEqual([mixed.postId, scheduled.postId]);
    expect(await idsOf({ accountIds: accounts.YOUTUBE })).toEqual([mixed.postId]);
    // [CMP-03.1] várias contas: posts com destino em qualquer uma delas.
    expect(await idsOf({ accountIds: `${accounts.YOUTUBE},${accounts.FACEBOOK}` })).toEqual([
      mixed.postId,
      scheduled.postId,
    ]);
    expect(await idsOf({ platform: 'FACEBOOK' })).toEqual([scheduled.postId]);
  });

  it.each([[{ from: '2027-01-01', to: '2027-04-04' }], [{ status: 'NOVO' }], [{ orderBy: 'caption' }]])(
    '[AGE-11.1][AGE-NF7] %o → 400 VALIDATION_ERROR',
    async (query) => {
      const res = await (await as('VIEWER')).list(query);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    },
  );

  it('[AGE-11.2][AGE-01.5] detalhe com conta, motivo, link e tentativas; status derivado dos destinos', async () => {
    const { postId, targets } = await seedPost([
      { platform: 'FACEBOOK', status: 'PUBLISHED' },
      { platform: 'TIKTOK', status: 'FAILED' },
    ]);
    await db.postTarget.update({
      where: { id: targets[0]!.id },
      data: {
        attempt: 1,
        permalink: 'https://facebook.com/p/1',
        publishedAt: new Date('2027-05-10T15:00:05Z'),
      },
    });
    await db.postTarget.update({
      where: { id: targets[1]!.id },
      data: { attempt: 3, failureReason: 'MEDIA_REJECTED', failureMessage: 'A rede recusou a mídia' },
    });
    const res = await (await as('VIEWER')).get(postId);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('PARTIALLY_FAILED');
    expect(res.body.targets).toMatchObject([
      {
        accountName: 'Conta FACEBOOK',
        status: 'PUBLISHED',
        attempts: 1,
        permalink: 'https://facebook.com/p/1',
        publishedAt: '2027-05-10T15:00:05.000Z',
      },
      {
        status: 'FAILED',
        attempts: 3,
        failureReason: 'MEDIA_REJECTED',
        failureMessage: 'A rede recusou a mídia',
      },
    ]);
  });

  it('[AGE-11.3] post inexistente → 404 POST_NOT_FOUND', async () => {
    const res = await (await as('VIEWER')).get(randomUUID());
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('POST_NOT_FOUND');
  });
});

describe('[AGE-12.1] auditoria', () => {
  it('[AGE-12.1] criar, editar, cancelar e apagar ficam registrados, sem a legenda', async () => {
    const api = await as('MANAGER');
    const created = (await api.create({ caption: 'Texto secreto do cliente', targets: [target('FACEBOOK')] }))
      .body as PostDetail;
    await api.update(created.id, { version: 1, caption: 'Outro texto secreto' });
    await api.cancel(created.id);
    await api.remove(created.id);
    const rows = await logs();
    expect(rows.map((r) => [r.action, r.entityId, r.userId])).toEqual([
      ['post.created', created.id, userId],
      ['post.updated', created.id, userId],
      ['post.canceled', created.id, userId],
      ['post.deleted', created.id, userId],
    ]);
    expect(JSON.stringify(rows.map((r) => r.data))).not.toMatch(/secreto/);
  });
});
