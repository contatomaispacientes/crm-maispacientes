/**
 * Posts em colaboração (spec 16, tarefa 3) pela api, com Postgres, RLS e Redis reais: validação dos
 * colaboradores na gravação, colaboradores e convites nas respostas, filtro "Em colaboração" no
 * calendário, na lista e nas Estatísticas, coluna do CSV, edição (versão e aprovação) e isolamento.
 */
import { randomUUID } from 'node:crypto';
import {
  COLLAB_MESSAGES,
  localDate,
  type CalendarResponse,
  type MetricsPostsResponse,
  type Paginated,
  type PostDetail,
  type PostSummary,
} from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { PrismaClient, SocialPlatform } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

const TZ = 'America/Sao_Paulo';
const HOUR = 3_600_000;

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let userId: string;
let ig: string;
let fb: string;
let token: string;

async function newAccount(locationId: string, platform: SocialPlatform, username: string | null) {
  const account = await db.socialAccount.create({
    data: {
      locationId,
      platform,
      authProvider: 'META_FACEBOOK',
      type: platform === 'FACEBOOK' ? 'FACEBOOK_PAGE' : 'INSTAGRAM_BUSINESS',
      externalId: randomUUID(),
      name: `Conta ${platform}`,
      username,
      status: 'ACTIVE',
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return account.id;
}

const call = (method: 'get' | 'post' | 'patch', path: string, locationId = ids.locationA1) => {
  const agent = request(app.getHttpServer());
  return agent[method](`/api/v1/locations/${locationId}${path}`).set('Authorization', `Bearer ${token}`);
};

const igTarget = (collaborators: string[], format = 'PHOTO') => ({
  accountId: ig,
  format,
  options: { collaborators },
});

/** Post criado direto no banco: destino Instagram (com ou sem colaboradores) e um do Facebook. */
async function seedPost(opts: {
  collaborators?: string[] | null;
  status?: 'DRAFT' | 'PUBLISHED';
  locationId?: string;
  accountId?: string;
}) {
  const locationId = opts.locationId ?? ids.locationA1;
  const published = opts.status === 'PUBLISHED';
  const at = new Date(Date.now() - HOUR);
  const post = await db.post.create({
    data: {
      locationId,
      caption: 'Legenda',
      createdBy: userId,
      plannedAt: published ? null : new Date(Date.now() + 2 * HOUR),
    },
  });
  const target = await db.postTarget.create({
    data: {
      postId: post.id,
      locationId,
      accountId: opts.accountId ?? ig,
      platform: 'INSTAGRAM',
      format: 'PHOTO',
      // `null` = destino antigo, com options `{}`.
      options: opts.collaborators ? { collaborators: opts.collaborators } : {},
      status: published ? 'PUBLISHED' : 'DRAFT',
      runAt: published ? at : null,
      publishedAt: published ? at : null,
      externalId: published ? `midia-${randomUUID()}` : null,
      attempt: published ? 1 : 0,
    },
  });
  return { postId: post.id, targetId: target.id };
}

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
  await db.locationUser.updateMany({
    where: { userId, locationId: ids.locationA1 },
    data: { role: 'MANAGER' },
  });
  token = new JwtService().sign(
    { sub: userId, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
  ig = await newAccount(ids.locationA1, 'INSTAGRAM', 'clinica.x');
  fb = await newAccount(ids.locationA1, 'FACEBOOK', null);
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[COL-01] colaboradores na gravação', () => {
  it('[COL-01.6][COL-06.1] criar guarda os @ normalizados nas opções e devolve `collaborators` no destino', async () => {
    const res = await call('post', '/posts').send({
      caption: 'Collab',
      targets: [igTarget(['@Dra.Ana', 'bia'])],
    });
    expect(res.status).toBe(201);
    const body = res.body as PostDetail;
    expect(body.targets[0]).toMatchObject({
      options: { collaborators: ['dra.ana', 'bia'] },
      collaborators: ['dra.ana', 'bia'],
    });
    expect(body.collabInvites).toEqual([]);
  });

  it('[COL-01.2] o próprio @ da conta é recusado com a mensagem do campo', async () => {
    const res = await call('post', '/posts').send({
      caption: 'x',
      targets: [igTarget(['bia', '@Clinica.X'])],
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.issues).toEqual([
      { path: 'targets.0.options.collaborators.1', message: COLLAB_MESSAGES.OWN_ACCOUNT },
    ]);
    expect(await db.post.count({ where: { locationId: ids.locationA1 } })).toBe(0);
  });

  it('[COL-01.2] 4º colaborador e @ inválido trazem a mensagem específica, não a genérica', async () => {
    const tooMany = await call('post', '/posts').send({
      caption: 'x',
      targets: [igTarget(['a', 'b', 'c', 'd'])],
    });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error.details).toEqual([
      { path: 'targets.0.options', message: COLLAB_MESSAGES.TOO_MANY },
    ]);
    const invalid = await call('post', '/posts').send({ caption: 'x', targets: [igTarget(['ana..bia'])] });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.details).toEqual([
      { path: 'targets.0.options', message: COLLAB_MESSAGES.HANDLE_INVALID },
    ]);
  });

  it('[COL-01.3] colaboradores em outra rede ou em formato sem collab são recusados', async () => {
    const facebook = await call('post', '/posts').send({
      caption: 'x',
      targets: [{ accountId: fb, format: 'TEXT', options: { collaborators: ['ana'] } }],
    });
    expect(facebook.status).toBe(400);
    expect(facebook.body.error.details.issues).toEqual([
      { path: 'targets.0.options.collaborators', message: COLLAB_MESSAGES.ONLY_INSTAGRAM },
    ]);
    const video = await call('post', '/posts').send({ caption: 'x', targets: [igTarget(['ana'], 'VIDEO')] });
    expect(video.status).toBe(400);
  });

  it('[COL-01.6] mudar colaboradores é editar: versão +1 e a aprovação recomeça', async () => {
    await db.location.update({ where: { id: ids.locationA1 }, data: { approvalMode: 'CLIENT' } });
    const { postId } = await seedPost({ collaborators: ['ana'] });
    await db.post.update({ where: { id: postId }, data: { approvalStatus: 'APPROVED', approvedVersion: 1 } });

    const res = await call('patch', `/posts/${postId}`).send({
      version: 1,
      targets: [igTarget(['ana', 'bia'])],
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ version: 2, approvalStatus: 'PENDING_CLIENT' });
    expect((res.body as PostDetail).targets[0]!.collaborators).toEqual(['ana', 'bia']);

    // Os mesmos colaboradores (em outra grafia) não são mudança.
    const same = await call('patch', `/posts/${postId}`).send({
      version: 2,
      targets: [igTarget(['@ANA', 'bia'])],
    });
    expect(same.status).toBe(200);
    expect(same.body.version).toBe(2);
  });

  it('[COL-01.6] destino antigo com options `{}`: salvar sem mudança não sobe a versão nem reinicia a aprovação', async () => {
    await db.location.update({ where: { id: ids.locationA1 }, data: { approvalMode: 'CLIENT' } });
    const { postId, targetId } = await seedPost({ collaborators: null });
    await db.post.update({ where: { id: postId }, data: { approvalStatus: 'APPROVED', approvedVersion: 1 } });
    await db.postTarget.update({ where: { id: targetId }, data: { preparedVersion: 1 } });

    // O front pode mandar as opções vazias ou já com o padrão: nenhum dos dois é mudança.
    for (const options of [{}, { collaborators: [] }]) {
      const res = await call('patch', `/posts/${postId}`).send({
        version: 1,
        targets: [{ accountId: ig, format: 'PHOTO', options }],
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ version: 1, approvalStatus: 'APPROVED' });
    }
    const kept = await db.postTarget.findUniqueOrThrow({ where: { id: targetId } });
    expect(kept).toMatchObject({ preparedVersion: 1, options: {} });

    // Só o comentário do destino: a regra de antes (APR-04.1, Regra 1.8) — versão +1 e nova
    // aprovação, mas a preparação passa para a versão nova sem ser descartada.
    const comment = await call('patch', `/posts/${postId}`).send({
      version: 1,
      targets: [{ accountId: ig, format: 'PHOTO', options: {}, firstCommentOverride: 'Oi' }],
    });
    expect(comment.status).toBe(200);
    expect(comment.body).toMatchObject({ version: 2, approvalStatus: 'PENDING_CLIENT' });
    const after = await db.postTarget.findUniqueOrThrow({ where: { id: targetId } });
    expect(after.preparedVersion).toBe(2);
  });

  it('[COL-02.4] depois da publicação os colaboradores não mudam (POST_LOCKED)', async () => {
    const { postId } = await seedPost({ collaborators: ['ana'], status: 'PUBLISHED' });
    const res = await call('patch', `/posts/${postId}`).send({ version: 1, targets: [igTarget(['bia'])] });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('POST_LOCKED');
    const target = await db.postTarget.findFirstOrThrow({ where: { postId } });
    expect(target.options).toEqual({ collaborators: ['ana'] });
  });
});

describe('[COL-03] convites no detalhe', () => {
  it('[COL-03.1][COL-03.2] o detalhe traz os convites gravados por destino, com a data da leitura', async () => {
    const { postId, targetId } = await seedPost({ collaborators: ['ana', 'bia'], status: 'PUBLISHED' });
    const checkedAt = new Date('2026-12-23T10:00:00Z');
    await db.postCollaborator.createMany({
      data: [
        { targetId, locationId: ids.locationA1, username: 'bia', status: 'PENDING', checkedAt },
        { targetId, locationId: ids.locationA1, username: 'ana', status: 'ACCEPTED', checkedAt },
      ],
    });

    const res = await call('get', `/posts/${postId}`);
    expect(res.status).toBe(200);
    expect((res.body as PostDetail).collabInvites).toEqual([
      { targetId, username: 'ana', status: 'ACCEPTED', checkedAt: checkedAt.toISOString() },
      { targetId, username: 'bia', status: 'PENDING', checkedAt: checkedAt.toISOString() },
    ]);
  });

  it('[COL-06.3] post de outra sub-conta continua 404', async () => {
    const otherIg = await newAccount(ids.locationB1, 'INSTAGRAM', 'outra');
    const { postId } = await seedPost({
      collaborators: ['ana'],
      locationId: ids.locationB1,
      accountId: otherIg,
    });
    const res = await call('get', `/posts/${postId}`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('POST_NOT_FOUND');
  });
});

describe('[COL-04.2] colaboradores nas listas e o filtro "Em colaboração"', () => {
  it('[COL-04.2] lista: `collaborators` por destino (destino antigo = []) e `collab=yes|no`', async () => {
    const withCollab = await seedPost({ collaborators: ['ana'] });
    const old = await seedPost({ collaborators: null });
    const otherIg = await newAccount(ids.locationB1, 'INSTAGRAM', 'outra');
    await seedPost({ collaborators: ['ana'], locationId: ids.locationB1, accountId: otherIg });

    const all = (await call('get', '/posts')).body as Paginated<PostSummary>;
    const byId = new Map(all.items.map((item) => [item.id, item]));
    expect(byId.get(withCollab.postId)!.targets[0]!.collaborators).toEqual(['ana']);
    expect(byId.get(old.postId)!.targets[0]!.collaborators).toEqual([]);

    const yes = (await call('get', '/posts').query({ collab: 'yes' })).body as Paginated<PostSummary>;
    expect(yes.items.map((item) => item.id)).toEqual([withCollab.postId]);
    expect(yes.total).toBe(1);
    const no = (await call('get', '/posts').query({ collab: 'no' })).body as Paginated<PostSummary>;
    expect(no.items.map((item) => item.id)).toEqual([old.postId]);

    const idsRes = await call('get', '/posts/ids').query({ collab: 'yes' });
    expect(idsRes.body.ids).toEqual([withCollab.postId]);

    const invalid = await call('get', '/posts').query({ collab: 'talvez' });
    expect(invalid.status).toBe(400);
  });

  it('[COL-04.2] calendário: `collaborators` por destino e `collab=yes|no`', async () => {
    const withCollab = await seedPost({ collaborators: ['ana', 'bia'] });
    const old = await seedPost({ collaborators: null });
    const today = localDate(new Date(), TZ);
    const range = { from: today, to: localDate(new Date(Date.now() + 2 * 86_400_000), TZ) };

    const all = (await call('get', '/posts/calendar').query(range)).body as CalendarResponse;
    const item = all.items.find((i) => i.id === withCollab.postId)!;
    expect(item.targets[0]!.collaborators).toEqual(['ana', 'bia']);
    expect(all.items.find((i) => i.id === old.postId)!.targets[0]!.collaborators).toEqual([]);

    const yes = (await call('get', '/posts/calendar').query({ ...range, collab: 'yes' }))
      .body as CalendarResponse;
    expect(yes.items.map((i) => i.id)).toEqual([withCollab.postId]);
    expect(yes.days.reduce((sum, day) => sum + day.count, 0)).toBe(1);
    const no = (await call('get', '/posts/calendar').query({ ...range, collab: 'no' }))
      .body as CalendarResponse;
    expect(no.items.map((i) => i.id)).toEqual([old.postId]);
  });

  it('[COL-04.2] Estatísticas: `collaborators` na tabela, filtro por destino e coluna no CSV', async () => {
    const withCollab = await seedPost({ collaborators: ['ana', 'bia'], status: 'PUBLISHED' });
    const without = await seedPost({ collaborators: null, status: 'PUBLISHED' });
    const today = localDate(new Date(), TZ);
    const range = { from: localDate(new Date(Date.now() - 2 * 86_400_000), TZ), to: today };

    const all = (await call('get', '/metrics/posts').query(range)).body as MetricsPostsResponse;
    const row = all.items.find((i) => i.targetId === withCollab.targetId)!;
    expect(row.collaborators).toEqual(['ana', 'bia']);
    expect(all.items.find((i) => i.targetId === without.targetId)!.collaborators).toEqual([]);

    const yes = (await call('get', '/metrics/posts').query({ ...range, collab: 'yes' }))
      .body as MetricsPostsResponse;
    expect(yes.items.map((i) => i.targetId)).toEqual([withCollab.targetId]);
    // Os KPIs saem da mesma base filtrada (MET-07.1).
    expect(yes.totals.posts).toBe(1);
    const no = (await call('get', '/metrics/posts').query({ ...range, collab: 'no' }))
      .body as MetricsPostsResponse;
    expect(no.items.map((i) => i.targetId)).toEqual([without.targetId]);
    const overview = await call('get', '/metrics/overview').query({ ...range, collab: 'yes' });
    expect(overview.status).toBe(200);

    const csv = await call('get', '/metrics/posts.csv').query({ ...range, collab: 'yes' });
    expect(csv.status).toBe(200);
    const lines = csv.text
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n');
    expect(lines[0]!.split(';').at(-1)).toBe('Colaboradores');
    expect(lines).toHaveLength(2);
    expect(lines[1]!.split(';').at(-1)).toBe("'@ana @bia");
  });
});
