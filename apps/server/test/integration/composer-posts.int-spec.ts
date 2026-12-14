/**
 * Posts no composer (spec 03, tarefa 4): dia pretendido, busca, filtros, miniatura e primeiro
 * comentário, com Postgres e RLS reais.
 */
import { randomUUID } from 'node:crypto';
import { COMMENT_SCOPES, type PostDetail, type PostSummary, REQUIRED_SCOPES } from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { PrismaClient, SocialAuthProvider, SocialPlatform } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let userId: string;
/** Contas com a permissão de comentar (Instagram e Facebook) e sem ela. */
let fb: string;
let ig: string;
let fbNoComment: string;
let tiktok: string;

const DAY = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY);

async function api() {
  await db.locationUser.updateMany({
    where: { userId, locationId: ids.locationA1 },
    data: { role: 'MANAGER' },
  });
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
    list: (query: Record<string, string | number> = {}) => call('get', '').query(query),
    get: (id: string) => call('get', `/${id}`),
  };
}

const SHAPE = {
  FACEBOOK: ['META_FACEBOOK', 'FACEBOOK_PAGE'],
  INSTAGRAM: ['META_FACEBOOK', 'INSTAGRAM_BUSINESS'],
  TIKTOK: ['TIKTOK', 'TIKTOK_PROFILE'],
  YOUTUBE: ['GOOGLE', 'YOUTUBE_CHANNEL'],
} as const;

/** Conta com grant ACTIVE; `comment` acrescenta a permissão de comentar da rede. */
async function newAccount(locationId: string, platform: SocialPlatform, comment: boolean) {
  const [authProvider, type] = SHAPE[platform];
  const scopes = [
    ...REQUIRED_SCOPES[authProvider as SocialAuthProvider],
    ...(comment ? (COMMENT_SCOPES[authProvider as SocialAuthProvider]?.[platform] ?? []) : []),
  ];
  const grant = await db.socialGrant.create({
    data: {
      locationId,
      authProvider,
      externalUserId: randomUUID(),
      status: 'ACTIVE',
      accessTokenEnc: 'cifrado',
      scopes,
      createdByUserId: userId,
    },
  });
  const account = await db.socialAccount.create({
    data: {
      locationId,
      grantId: grant.id,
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

const fbTarget = (accountId = fb, extra: object = {}) => ({ accountId, format: 'TEXT', ...extra });
const igTarget = (extra: object = {}) => ({ accountId: ig, format: 'PHOTO', ...extra });

type Issue = { code: string; field: string };
const issuesOf = (body: { error: { details: { targets: { accountId: string; issues: Issue[] }[] } } }) =>
  Object.fromEntries(body.error.details.targets.map((t) => [t.accountId, t.issues.map((i) => i.code)]));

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
  await db.asset.updateMany({
    where: { id: { in: [ids.assetA1, ids.assetA2] } },
    data: { status: 'READY', width: 1080, height: 1080 },
  });
  fb = await newAccount(ids.locationA1, 'FACEBOOK', true);
  ig = await newAccount(ids.locationA1, 'INSTAGRAM', true);
  fbNoComment = await newAccount(ids.locationA1, 'FACEBOOK', false);
  tiktok = await newAccount(ids.locationA1, 'TIKTOK', false);
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[CMP-08] dia pretendido', () => {
  it('[CMP-08.1][CMP-08.2] rascunho aceita dia no passado; agendar grava o horário como dia pretendido', async () => {
    const posts = await api();
    const past = '2026-01-10T12:00:00.000Z';
    const created = await posts.create({ caption: 'Rascunho', plannedAt: past, targets: [fbTarget()] });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ status: 'DRAFT', plannedAt: past, scheduledAt: null });

    const moved = await posts.update(created.body.id, { version: 1, plannedAt: '2026-01-11T09:00:00.000Z' });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ plannedAt: '2026-01-11T09:00:00.000Z', version: 2 });

    const at = inDays(2);
    at.setUTCSeconds(0, 0);
    const scheduled = await posts.schedule(created.body.id, { at: at.toISOString() });
    expect(scheduled.status).toBe(200);
    expect(scheduled.body).toMatchObject({ scheduledAt: at.toISOString(), plannedAt: at.toISOString() });
  });
});

describe('[AGE-04.3] preparação ao editar', () => {
  /** Post agendado com o destino já preparado para a versão atual. */
  async function preparedPost() {
    const posts = await api();
    const created = await posts.create({ caption: 'Post', firstComment: 'Antes', targets: [fbTarget()] });
    await posts.schedule(created.body.id, { at: inDays(2).toISOString() });
    const { version } = await db.post.findUniqueOrThrow({ where: { id: created.body.id } });
    await db.postTarget.updateMany({
      where: { postId: created.body.id },
      data: { preparedVersion: version, publishStateEnc: 'estado-cifrado' },
    });
    return { posts, postId: created.body.id as string, version };
  }
  const target = (postId: string) => db.postTarget.findFirstOrThrow({ where: { postId } });

  it('[CMP-08.1][CMP-11.1] mudar só o dia pretendido ou o comentário leva a preparação para a versão nova', async () => {
    const { posts, postId, version } = await preparedPost();
    const res = await posts.update(postId, {
      version,
      plannedAt: inDays(3).toISOString(),
      firstComment: 'Depois',
      targets: [fbTarget(fb, { firstCommentOverride: 'Próprio' })],
    });
    expect(res.status).toBe(200);
    expect(res.body.version).toBe(version + 1);
    expect(await target(postId)).toMatchObject({
      preparedVersion: version + 1,
      publishStateEnc: 'estado-cifrado',
    });
  });

  it('[AGE-04.3] mudar a legenda continua descartando a preparação', async () => {
    const { posts, postId, version } = await preparedPost();
    expect((await posts.update(postId, { version, caption: 'Outra legenda' })).status).toBe(200);
    expect(await target(postId)).toMatchObject({ preparedVersion: null, publishStateEnc: null });
  });
});

describe('[CMP-11] primeiro comentário', () => {
  it('[CMP-11.1] comentário-base e o próprio do destino são salvos e voltam no detalhe', async () => {
    const posts = await api();
    const res = await posts.create({
      caption: 'Post',
      firstComment: '#saude',
      targets: [fbTarget(), fbTarget(fbNoComment, { firstCommentOverride: 'Só nesta Página' })],
    });
    expect(res.status).toBe(201);
    const detail = res.body as PostDetail;
    expect(detail.firstComment).toBe('#saude');
    expect(detail.targets.map((t) => [t.accountId, t.firstCommentOverride, t.comment])).toEqual([
      [fb, null, null],
      [fbNoComment, 'Só nesta Página', null],
    ]);
  });

  it('[CMP-11.2] comentário acima do limite: o rascunho aceita; agendar → 422 COMMENT_TOO_LONG', async () => {
    const posts = await api();
    const long = 'a'.repeat(2_201);
    const created = await posts.create({
      caption: 'Post',
      firstComment: long,
      mediaAssetIds: [ids.assetA1],
      targets: [igTarget(), fbTarget(fb, { format: 'PHOTO' })],
    });
    expect(created.status).toBe(201);

    const res = await posts.schedule(created.body.id, { at: inDays(2).toISOString() });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('POST_VALIDATION_FAILED');
    // 2.201 cabe no Facebook (8.000), não no Instagram (2.200).
    expect(issuesOf(res.body)).toEqual({ [ig]: ['COMMENT_TOO_LONG'] });
    expect((await posts.get(created.body.id)).body.status).toBe('DRAFT');
  });

  it('[CMP-11.5] conta sem a permissão de comentar → COMMENT_PERMISSION_MISSING naquele destino e nada agendado', async () => {
    const posts = await api();
    const created = await posts.create({
      caption: 'Post',
      firstComment: 'Agende pelo link',
      targets: [fbTarget(), fbTarget(fbNoComment)],
    });
    const res = await posts.schedule(created.body.id, { at: inDays(2).toISOString() });
    expect(res.status).toBe(422);
    expect(issuesOf(res.body)).toEqual({ [fbNoComment]: ['COMMENT_PERMISSION_MISSING'] });
    const after = (await posts.get(created.body.id)).body as PostDetail;
    expect(after.targets.every((t) => t.status === 'DRAFT')).toBe(true);

    // Sem comentário, a mesma conta agenda.
    const cleared = await posts.update(created.body.id, { version: after.version, firstComment: null });
    expect(cleared.status).toBe(200);
    expect((await posts.schedule(created.body.id, { at: inDays(2).toISOString() })).status).toBe(200);
  });

  it('[CMP-11.1] TikTok e YouTube ignoram o comentário: nenhuma issue de comentário nesses destinos', async () => {
    const posts = await api();
    const created = await posts.create({
      caption: 'Post',
      firstComment: 'x'.repeat(8_000),
      targets: [{ accountId: tiktok, format: 'VIDEO' }],
    });
    const res = await posts.schedule(created.body.id, { at: inDays(2).toISOString() });
    // O TikTok recusa pela falta de vídeo, não pelo comentário.
    expect(res.status).toBe(422);
    const codes = issuesOf(res.body)[tiktok] ?? [];
    expect(codes.length).toBeGreaterThan(0);
    expect(codes.filter((c) => c.startsWith('COMMENT_'))).toEqual([]);
  });

  it('[CMP-04.3][CMP-11.1] destino publicado bloqueia mudar o comentário-base e o do destino → 409 POST_LOCKED', async () => {
    const posts = await api();
    const created = await posts.create({ caption: 'Post', firstComment: 'Antes', targets: [fbTarget()] });
    await db.postTarget.updateMany({
      where: { postId: created.body.id },
      data: { status: 'PUBLISHED', runAt: new Date(), publishedAt: new Date() },
    });

    const base = await posts.update(created.body.id, { version: 1, firstComment: 'Depois' });
    expect(base.status).toBe(409);
    expect(base.body.error.code).toBe('POST_LOCKED');

    const own = await posts.update(created.body.id, {
      version: 1,
      targets: [fbTarget(fb, { firstCommentOverride: 'Outro' })],
    });
    expect(own.status).toBe(409);
    expect(own.body.error.code).toBe('POST_LOCKED');
    expect((await db.post.findUniqueOrThrow({ where: { id: created.body.id } })).firstComment).toBe('Antes');
  });
});

describe('[CMP-08.1] lista por período', () => {
  it('[CMP-08.1][AGE-11.1] rascunho entra na lista pelo dia pretendido; agendado, pelo horário', async () => {
    const posts = await api();
    const draft = await posts.create({
      caption: 'Rascunho do dia 10',
      plannedAt: '2027-03-10T15:00:00.000Z',
      targets: [fbTarget()],
    });
    await posts.create({ caption: 'Rascunho sem dia', targets: [fbTarget()] });
    const res = await posts.list({ from: '2027-03-10', to: '2027-03-10' });
    expect(res.body.items.map((p: PostSummary) => p.id)).toEqual([draft.body.id]);
    expect((await posts.list({ from: '2027-03-11', to: '2027-03-11' })).body.total).toBe(0);
  });
});

describe('[CMP-03] busca e filtros', () => {
  const captions = (items: PostSummary[]) => items.map((p) => p.captionPreview).sort();

  it('[CMP-03.2] busca na legenda e nos ajustes, sem acento nem maiúsculas', async () => {
    const posts = await api();
    await posts.create({ caption: 'Cirurgia PLÁSTICA na clínica', targets: [fbTarget()] });
    await posts.create({
      caption: 'Outro assunto',
      targets: [fbTarget(fb, { captionOverride: 'Ajuste com Rinoplastia' })],
    });
    await posts.create({ caption: 'Nada a ver', targets: [fbTarget()] });

    expect(captions((await posts.list({ q: 'cirurgia plastica' })).body.items)).toEqual([
      'Cirurgia PLÁSTICA na clínica',
    ]);
    expect(captions((await posts.list({ q: 'CLINICA' })).body.items)).toEqual([
      'Cirurgia PLÁSTICA na clínica',
    ]);
    expect(captions((await posts.list({ q: 'rinoplástia' })).body.items)).toEqual(['Outro assunto']);
  });

  it('[CMP-03.2] `%`, `_` e `\\` do termo valem como texto, não como curinga', async () => {
    const posts = await api();
    for (const caption of [
      'desconto de 100% hoje',
      'desconto de 1000 hoje',
      'a_b_c',
      'axbxc',
      'c:\\x\\y',
      'c:zxzy',
    ]) {
      await posts.create({ caption, targets: [fbTarget()] });
    }
    expect(captions((await posts.list({ q: '100%' })).body.items)).toEqual(['desconto de 100% hoje']);
    expect(captions((await posts.list({ q: 'a_b' })).body.items)).toEqual(['a_b_c']);
    expect(captions((await posts.list({ q: '\\x\\' })).body.items)).toEqual(['c:\\x\\y']);
  });

  it('[CMP-03.2] a busca acompanha a edição da legenda', async () => {
    const posts = await api();
    const created = await posts.create({ caption: 'Primeira versão', targets: [fbTarget()] });
    await posts.update(created.body.id, { version: 1, caption: 'Segunda edição' });
    expect((await posts.list({ q: 'primeira' })).body.total).toBe(0);
    expect((await posts.list({ q: 'segunda' })).body.total).toBe(1);
  });

  it('[CMP-03.2] o ajuste de um destino cancelado continua na busca depois de outra edição', async () => {
    const posts = await api();
    const created = await posts.create({
      caption: 'Base',
      targets: [fbTarget(), fbTarget(fbNoComment, { captionOverride: 'Texto do ajuste' })],
    });
    await db.postTarget.updateMany({
      where: { postId: created.body.id, accountId: fbNoComment },
      data: { status: 'CANCELED' },
    });
    expect((await posts.list({ q: 'ajuste' })).body.total).toBe(1);
    await posts.update(created.body.id, { version: 1, caption: 'Base editada' });
    expect((await posts.list({ q: 'ajuste' })).body.total).toBe(1);
  });

  it('[CMP-03.1] filtra por várias contas', async () => {
    const posts = await api();
    await posts.create({ caption: 'Do fb', targets: [fbTarget()] });
    await posts.create({ caption: 'Do outro fb', targets: [fbTarget(fbNoComment)] });
    await posts.create({ caption: 'Do tiktok', targets: [{ accountId: tiktok, format: 'VIDEO' }] });

    const res = await posts.list({ accountIds: `${fb},${fbNoComment}` });
    expect(captions(res.body.items)).toEqual(['Do fb', 'Do outro fb']);
  });

  it('[CMP-NF4][CMP-03.1][CMP-03.2] busca e filtros não trazem posts de outra sub-conta', async () => {
    const posts = await api();
    const otherAccount = await newAccount(ids.locationA2, 'FACEBOOK', true);
    const other = await db.post.create({
      data: {
        locationId: ids.locationA2,
        caption: 'Segredo da outra sub-conta',
        searchText: 'segredo da outra sub-conta',
        createdBy: userId,
      },
    });
    await db.postTarget.create({
      data: {
        postId: other.id,
        locationId: ids.locationA2,
        accountId: otherAccount,
        platform: 'FACEBOOK',
        format: 'TEXT',
        status: 'DRAFT',
      },
    });
    expect((await posts.list({ q: 'segredo' })).body.total).toBe(0);
    expect((await posts.list({ accountIds: otherAccount })).body.total).toBe(0);
  });
});

describe('[CMP-01.5] miniatura na lista', () => {
  it('[CMP-01.5] primeira mídia como miniatura e a contagem de mídias', async () => {
    const posts = await api();
    await db.asset.create({
      data: {
        id: randomUUID(),
        locationId: ids.locationA1,
        kind: 'VIDEO',
        fileName: 'video.mp4',
        storageKey: `locations/${ids.locationA1}/assets/video-${randomUUID()}`,
        mime: 'video/mp4',
        sizeBytes: 1000n,
        status: 'READY',
        createdBy: userId,
      },
    });
    const video = await db.asset.findFirstOrThrow({ where: { locationId: ids.locationA1, kind: 'VIDEO' } });
    await posts.create({
      caption: 'Com mídia',
      mediaAssetIds: [ids.assetA1, video.id],
      targets: [fbTarget()],
    });
    await posts.create({ caption: 'Sem mídia', targets: [fbTarget()] });

    const items = (await posts.list()).body.items as PostSummary[];
    const withMedia = items.find((p) => p.captionPreview === 'Com mídia')!;
    expect(withMedia.mediaCount).toBe(2);
    expect(withMedia.thumbnail).toEqual({
      kind: 'IMAGE',
      url: expect.stringMatching(new RegExp(`/locations/${ids.locationA1}/assets/${ids.assetA1}$`)),
    });
    expect(items.find((p) => p.captionPreview === 'Sem mídia')).toMatchObject({
      mediaCount: 0,
      thumbnail: null,
    });
  });
});
