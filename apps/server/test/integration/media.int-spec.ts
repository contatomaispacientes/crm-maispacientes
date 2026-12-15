/** Biblioteca de mídia (FND-09) com Postgres, Redis, RustFS e o worker de verdade. */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { AssetDto, AssetUploadDto, PostTargetStatus } from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Queue } from 'bullmq';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createWorker } from '../../src/app/bootstrap';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { MEDIA_QUEUE, MediaQueue } from '../../src/modules/media/media-queue';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET, testEnv } from '../test-api';

let app: INestApplication;
let worker: INestApplicationContext;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
/** MANAGER, EDITOR e VIEWER são o mesmo usuário com o vínculo trocado. */
let userId: string;

const MB = 1024 * 1024;
const FILE = Buffer.from('conteudo-de-uma-imagem-de-mentira');

function api() {
  const token = new JwtService().sign(
    { sub: userId, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
  const call = (method: 'get' | 'post' | 'delete', path: string) => {
    const client = request(app.getHttpServer());
    return client[method](`/api/v1/locations/${ids.locationA1}/assets${path}`).set(
      'Authorization',
      `Bearer ${token}`,
    );
  };
  return {
    upload: (body: object) => call('post', '/uploads').send(body),
    complete: (id: string) => call('post', `/${id}/complete`),
    list: (query: Record<string, string | number> = {}) => call('get', '').query(query),
    get: (id: string) => call('get', `/${id}`),
    remove: (id: string) => call('delete', `/${id}`),
  };
}

const uploadBody = (overrides: object = {}) => ({
  fileName: 'foto.jpg',
  mime: 'image/jpeg',
  sizeBytes: FILE.length,
  ...overrides,
});

async function requestUpload(overrides: object = {}): Promise<AssetUploadDto> {
  const res = await api().upload(uploadBody(overrides));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as AssetUploadDto;
}

/** O que o navegador faz: PUT direto no storage com os cabeçalhos exigidos. */
const put = (upload: AssetUploadDto, body: Buffer, headers = upload.requiredHeaders) =>
  fetch(upload.uploadUrl, { method: 'PUT', headers, body: new Uint8Array(body) });

/** Grava um objeto na chave do asset sem passar pela URL da API (para forçar divergência). */
async function putRaw(key: string, body: Buffer, mime: string) {
  const client = new S3Client({
    endpoint: inject('s3Endpoint'),
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: 'crm-test-access', secretAccessKey: 'crm-test-s3-secret' },
  });
  await client.send(new PutObjectCommand({ Bucket: 'crm-media', Key: key, Body: body, ContentType: mime }));
  client.destroy();
}

const keyOf = (assetId: string) => `locations/${ids.locationA1}/assets/${assetId}`;
const publicUrl = (key: string) => `${inject('mediaPublicUrl')}/${key}`;
const publicStatus = async (key: string) => (await fetch(publicUrl(key))).status;
const objectIsGone = (key: string) =>
  vi.waitFor(async () => expect(await publicStatus(key)).toBe(404), { timeout: 15_000, interval: 200 });

async function uploadReady(): Promise<AssetDto> {
  const upload = await requestUpload();
  expect((await put(upload, FILE)).status).toBe(200);
  const res = await api().complete(upload.assetId);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as AssetDto;
}

const logs = () =>
  db.auditLog.findMany({ where: { agencyId: ids.agencyA, userId }, orderBy: [{ createdAt: 'asc' }] });

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  await redis.flushdb();
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
  Object.assign(process.env, testEnv());
  worker = await createWorker();
});

beforeEach(async () => {
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
});

afterAll(async () => {
  await worker.close();
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[FND-09.1] pedido de upload', () => {
  it('[FND-09.1] devolve URL pré-assinada de 15 min para uma chave gerada pelo servidor', async () => {
    const before = Date.now();
    const upload = await requestUpload({ fileName: '../../etc/passwd' });

    const url = new URL(upload.uploadUrl);
    expect(url.pathname).toBe(`/crm-media/${keyOf(upload.assetId)}`);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
    expect(url.searchParams.get('X-Amz-SignedHeaders')!.split(';')).toEqual(
      expect.arrayContaining(['content-length', 'content-type']),
    );
    expect(upload.requiredHeaders).toEqual({ 'Content-Type': 'image/jpeg' });
    const ttl = new Date(upload.expiresAt).getTime() - before;
    expect(ttl).toBeGreaterThan(14 * 60_000);
    expect(ttl).toBeLessThanOrEqual(15 * 60_000 + 5_000);

    const row = await db.asset.findUniqueOrThrow({ where: { id: upload.assetId } });
    expect(row).toMatchObject({
      locationId: ids.locationA1,
      storageKey: keyOf(upload.assetId),
      status: 'PENDING',
      kind: 'IMAGE',
      fileName: 'passwd',
      createdBy: userId,
    });
  });

  it.each([
    ['image/gif', 10, 'MEDIA_TYPE_NOT_ALLOWED'],
    ['text/html', 10, 'MEDIA_TYPE_NOT_ALLOWED'],
    ['image/svg+xml', 10, 'MEDIA_TYPE_NOT_ALLOWED'],
    ['image/jpeg; charset=utf-8', 10, 'MEDIA_TYPE_NOT_ALLOWED'],
    ['image/jpeg', 30 * MB + 1, 'MEDIA_TOO_LARGE'],
    ['video/mp4', 1024 * MB + 1, 'MEDIA_TOO_LARGE'],
    ['application/pdf', 100 * MB + 1, 'MEDIA_TOO_LARGE'],
  ])('[FND-09.2] %s com %i bytes → 422 %s, sem criar asset', async (mime, sizeBytes, code) => {
    const res = await api().upload(uploadBody({ mime, sizeBytes }));
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe(code);
    expect(await db.asset.count({ where: { locationId: ids.locationA1 } })).toBe(1);
  });

  it('[FND-08.1] campo desconhecido (ex.: storageKey) → 400', async () => {
    const res = await api().upload(uploadBody({ storageKey: 'locations/outra/assets/x' }));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('[FND-09.1] VIEWER não pede upload nem exclui (403), mas lista', async () => {
    await db.locationUser.updateMany({ where: { userId }, data: { role: 'VIEWER' } });
    expect((await api().upload(uploadBody())).status).toBe(403);
    expect((await api().complete(ids.assetA1)).status).toBe(403);
    expect((await api().remove(ids.assetA1)).status).toBe(403);
    expect((await api().list()).status).toBe(200);
  });

  it('[FND-07.1] o 61º pedido de URL no mesmo minuto → 429 com Retry-After', async () => {
    for (let i = 0; i < 60; i += 1) expect((await api().upload(uploadBody())).status).toBe(201);
    const res = await api().upload(uploadBody());
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('[FND-09.3] envio e confirmação', () => {
  it('[FND-09.3][FND-09.6] upload real + complete → READY, acessível pela URL pública', async () => {
    const asset = await uploadReady();
    expect(asset).toMatchObject({
      status: 'READY',
      kind: 'IMAGE',
      mime: 'image/jpeg',
      sizeBytes: FILE.length,
      publicUrl: publicUrl(keyOf(asset.id)),
    });
    expect(asset).not.toHaveProperty('storageKey');

    const download = await fetch(asset.publicUrl);
    expect(download.status).toBe(200);
    expect(Buffer.from(await download.arrayBuffer())).toEqual(FILE);
  });

  it('[FND-09.6] o bucket não permite listar os arquivos sem credencial', async () => {
    await uploadReady();
    const res = await fetch(`${inject('mediaPublicUrl')}?list-type=2`);
    expect(res.status).toBe(403);
  });

  it('[FND-09.3] complete repetido devolve o mesmo asset e audita uma vez só', async () => {
    const first = await uploadReady();
    const again = await api().complete(first.id);
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first);
    expect((await logs()).map((l) => [l.action, l.entityId, l.locationId])).toEqual([
      ['asset.uploaded', first.id, ids.locationA1],
    ]);
  });

  it('[FND-09.3] dois complete simultâneos: os dois recebem o asset, uma auditoria', async () => {
    const upload = await requestUpload();
    await put(upload, FILE);
    const results = await Promise.all([api().complete(upload.assetId), api().complete(upload.assetId)]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(await logs()).toHaveLength(1);
  });

  it.each([
    ['tamanho maior que o declarado', Buffer.concat([FILE, FILE]), 'image/jpeg'],
    ['tipo diferente do declarado', FILE, 'text/html'],
  ])('[FND-09.3] %s → 422 MEDIA_UPLOAD_MISMATCH e objeto apagado', async (_case, body, mime) => {
    const upload = await requestUpload();
    await putRaw(keyOf(upload.assetId), body, mime);
    expect(await publicStatus(keyOf(upload.assetId))).toBe(200);

    const res = await api().complete(upload.assetId);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('MEDIA_UPLOAD_MISMATCH');
    expect(await db.asset.findUnique({ where: { id: upload.assetId } })).toBeNull();
    await objectIsGone(keyOf(upload.assetId));
  });

  it('[FND-09.3] complete sem o arquivo no storage → 422 MEDIA_UPLOAD_MISMATCH', async () => {
    const upload = await requestUpload();
    const res = await api().complete(upload.assetId);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('MEDIA_UPLOAD_MISMATCH');
    expect(await db.asset.findUnique({ where: { id: upload.assetId } })).toBeNull();
  });

  it('[FND-09.2] o storage recusa tamanho diferente do assinado', async () => {
    const upload = await requestUpload();
    const res = await put(upload, Buffer.concat([FILE, Buffer.from('a mais')]));
    expect(res.status).toBe(403);
    expect(await publicStatus(keyOf(upload.assetId))).toBe(404);
  });

  it('[FND-09.2] o storage recusa Content-Type diferente do assinado', async () => {
    const upload = await requestUpload();
    const res = await put(upload, FILE, { 'Content-Type': 'text/html' });
    expect(res.status).toBe(403);
    expect(await publicStatus(keyOf(upload.assetId))).toBe(404);
  });
});

describe('[FND-09.4] lista, detalhe e exclusão', () => {
  async function seedLibrary() {
    await db.asset.deleteMany({ where: { locationId: ids.locationA1 } });
    const rows = [
      ['banner.jpg', 'IMAGE', 300, 1, 'READY'],
      ['aula 100%.mp4', 'VIDEO', 900, 2, 'READY'],
      ['Contrato_final.pdf', 'DOCUMENT', 100, 3, 'READY'],
      ['enviando.jpg', 'IMAGE', 50, 4, 'PENDING'],
    ] as const;
    await db.asset.createMany({
      data: rows.map(([fileName, kind, size, day, status]) => {
        const id = randomUUID();
        return {
          id,
          locationId: ids.locationA1,
          createdBy: userId,
          kind,
          fileName,
          status,
          storageKey: keyOf(id),
          mime: 'image/jpeg',
          sizeBytes: BigInt(size),
          createdAt: new Date(Date.UTC(2026, 10, day)),
        };
      }),
    });
  }

  const names = (res: request.Response) => (res.body.items as AssetDto[]).map((a) => a.fileName);

  it('[FND-09.4] mais recentes primeiro, sem os envios ainda não confirmados', async () => {
    await seedLibrary();
    const res = await api().list();
    expect(res.status).toBe(200);
    expect(names(res)).toEqual(['Contrato_final.pdf', 'aula 100%.mp4', 'banner.jpg']);
    expect(res.body).toMatchObject({ page: 1, pageSize: 20, total: 3 });
  });

  it('[FND-09.4] pagina', async () => {
    await seedLibrary();
    const res = await api().list({ page: 2, pageSize: 2 });
    expect(names(res)).toEqual(['banner.jpg']);
    expect(res.body.total).toBe(3);
  });

  it('[FND-09.4] filtra por tipo e busca por nome sem diferenciar maiúsculas', async () => {
    await seedLibrary();
    expect(names(await api().list({ kind: 'VIDEO' }))).toEqual(['aula 100%.mp4']);
    expect(names(await api().list({ search: 'CONTRATO' }))).toEqual(['Contrato_final.pdf']);
  });

  it.each([
    ['%', ['aula 100%.mp4']],
    ['_', ['Contrato_final.pdf']],
    ["' OR 1=1 --", []],
  ])('[FND-08.2] busca "%s" é texto literal', async (search, expected) => {
    await seedLibrary();
    const res = await api().list({ search });
    expect(res.status).toBe(200);
    expect(names(res)).toEqual(expected);
  });

  it.each([
    ['created_asc', ['banner.jpg', 'aula 100%.mp4', 'Contrato_final.pdf']],
    ['size_desc', ['aula 100%.mp4', 'banner.jpg', 'Contrato_final.pdf']],
  ])('[FND-08.2] ordena por %s', async (sort, expected) => {
    await seedLibrary();
    expect(names(await api().list({ sort }))).toEqual(expected);
  });

  it.each([{ sort: 'storage_key' }, { kind: 'AUDIO' }, { orderBy: 'id' }] as Record<string, string>[])(
    '[FND-08.2] %o fora da lista fechada → 400',
    async (query) => {
      const res = await api().list(query);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    },
  );

  it('[FND-09.4] detalhe do asset', async () => {
    const asset = await uploadReady();
    const res = await api().get(asset.id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(asset);
  });

  it('[FND-09.4][FND-10.1] excluir remove a linha e o objeto, e audita', async () => {
    const asset = await uploadReady();
    const res = await api().remove(asset.id);
    expect(res.status).toBe(204);
    expect(await db.asset.findUnique({ where: { id: asset.id } })).toBeNull();
    await objectIsGone(keyOf(asset.id));
    expect((await logs()).map((l) => l.action)).toEqual(['asset.uploaded', 'asset.deleted']);
    expect((await api().remove(asset.id)).status).toBe(404);
  });

  it('[FND-09.4] asset de outra sub-conta → 404', async () => {
    for (const res of [
      await api().get(ids.assetB1),
      await api().remove(ids.assetB1),
      await api().complete(ids.assetB1),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    }
    expect(await db.asset.count({ where: { id: ids.assetB1 } })).toBe(1);
  });

  it('[FND-09.4] id que não é uuid → 400', async () => {
    expect((await api().get('1%27%20OR%201=1')).status).toBe(400);
  });
});

describe('[AGE-02.1] medição depois do complete', () => {
  const png = readFileSync(join(__dirname, '../fixtures/media/image.png'));

  it('[AGE-02.1][AGE-NF6] complete enfileira asset-probe só com ids, e o worker grava as medidas', async () => {
    const upload = await requestUpload({ fileName: 'quadro.png', mime: 'image/png', sizeBytes: png.length });
    expect((await put(upload, png)).status).toBe(200);
    expect((await api().complete(upload.assetId)).status).toBe(200);

    const job = await app.get<Queue>(getQueueToken(MEDIA_QUEUE)).getJob(`asset-probe-${upload.assetId}`);
    expect(job?.name).toBe('asset-probe');
    expect(job?.data).toEqual({ agencyId: ids.agencyA, locationId: ids.locationA1, assetId: upload.assetId });

    await vi.waitFor(
      async () => {
        const res = await api().get(upload.assetId);
        expect(res.body).toMatchObject({ width: 40, height: 30, durationMs: null });
      },
      { timeout: 15_000, interval: 200 },
    );
  });

  it('[AGE-02.1] fila fora não recusa o complete: o asset fica pronto, sem medidas', async () => {
    const enqueue = vi
      .spyOn(app.get(MediaQueue), 'enqueueProbe')
      .mockRejectedValueOnce(new Error('redis fora'));
    const asset = await uploadReady();
    expect(enqueue).toHaveBeenCalledOnce();
    enqueue.mockRestore();
    expect(asset).toMatchObject({ status: 'READY', width: null, height: null });
  });
});

describe('[AGE-02.1] ASSET_IN_USE: mídia de post não encerrado não sai', () => {
  /** Post da sub-conta A1 com a mídia e um destino por status, criado como superusuário. */
  async function attach(assetId: string, statuses: PostTargetStatus[], deletedAt: Date | null = null) {
    const post = await db.post.create({
      data: { locationId: ids.locationA1, caption: 'Legenda', createdBy: userId, deletedAt },
    });
    await db.postMedia.create({
      data: { postId: post.id, locationId: ids.locationA1, assetId, position: 0 },
    });
    for (const status of statuses) {
      const account = await db.socialAccount.create({
        data: {
          locationId: ids.locationA1,
          platform: 'TIKTOK',
          authProvider: 'TIKTOK',
          type: 'TIKTOK_PROFILE',
          externalId: randomUUID(),
          name: 'Perfil',
          status: 'ACTIVE',
          statusChangedAt: new Date(),
          connectedAt: new Date(),
        },
      });
      await db.postTarget.create({
        data: {
          postId: post.id,
          locationId: ids.locationA1,
          accountId: account.id,
          platform: 'TIKTOK',
          format: 'VIDEO',
          status,
        },
      });
    }
    return post.id;
  }

  it.each([
    ['rascunho', ['DRAFT']],
    ['agendado', ['SCHEDULED']],
    ['em publicação', ['PUBLISHED', 'PUBLISHING']],
    ['com falha', ['PUBLISHED', 'FAILED']],
    ['retido', ['ON_HOLD', 'CANCELED']],
  ] as [string, PostTargetStatus[]][])('[AGE-02.1] post %s → 409 ASSET_IN_USE', async (_label, statuses) => {
    const asset = await uploadReady();
    await attach(asset.id, statuses);
    const res = await api().remove(asset.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ASSET_IN_USE');
    expect(await db.asset.count({ where: { id: asset.id } })).toBe(1);
    expect(await publicStatus(keyOf(asset.id))).toBe(200);
    expect((await logs()).map((l) => l.action)).toEqual(['asset.uploaded']);
  });

  it.each([
    ['publicado', ['PUBLISHED'], null],
    ['publicado em parte e cancelado no resto', ['PUBLISHED', 'CANCELED'], null],
    ['apagado', ['DRAFT'], new Date()],
  ] as [string, PostTargetStatus[], Date | null][])(
    '[AGE-02.1] post %s libera a mídia',
    async (_label, statuses, deletedAt) => {
      const asset = await uploadReady();
      const postId = await attach(asset.id, statuses, deletedAt);
      expect((await api().remove(asset.id)).status).toBe(204);
      expect(await db.postMedia.count({ where: { postId } })).toBe(0);
      await objectIsGone(keyOf(asset.id));
    },
  );

  it('[LOP-03.3] post-modelo de série: bloqueia com a série ativa e libera depois de encerrada', async () => {
    const asset = await uploadReady();
    const templateId = await attach(asset.id, ['DRAFT']);
    await db.post.update({ where: { id: templateId }, data: { isSeriesTemplate: true } });
    const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
    const series = await db.postSeries.create({
      data: {
        locationId: ids.locationA1,
        templatePostId: templateId,
        weekdays: [1],
        minuteOfDay: 540,
        startsOn: today,
        materializedUntil: today,
        createdBy: userId,
      },
    });
    const blocked = await api().remove(asset.id);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('ASSET_IN_USE');

    await db.postSeries.update({ where: { id: series.id }, data: { endedAt: new Date() } });
    expect((await api().remove(asset.id)).status).toBe(204);
    expect(await db.postMedia.count({ where: { postId: templateId } })).toBe(0);
    await objectIsGone(keyOf(asset.id));
  });
});
