/** Importação CSV (spec 06, tarefa 5): validação, criação nos dois modos, lista e desfazer, com RLS real. */
import { randomUUID } from 'node:crypto';
import type {
  ImportCommitResponse,
  ImportListResponse,
  ImportPreviewResponse,
  ImportUndoResponse,
} from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { PrismaClient, SocialAccountStatus, SocialPlatform } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { ImportsService } from '../../src/modules/imports/imports.service';
import { PostsService } from '../../src/modules/posts/posts.service';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_JWT_SECRET } from '../test-api';

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
/** MANAGER, EDITOR e VIEWER são o mesmo usuário com o vínculo trocado. */
let userId: string;
let facebook: string;
let instagram: string;

type Role = 'MANAGER' | 'EDITOR' | 'VIEWER';

async function as(role: Role, locationId = ids.locationA1) {
  await db.locationUser.updateMany({ where: { userId, locationId: ids.locationA1 }, data: { role } });
  const token = new JwtService().sign(
    { sub: userId, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
  const call = (method: 'get' | 'post', path: string) => {
    const agent = request(app.getHttpServer());
    return agent[method](`/api/v1/locations/${locationId}/imports${path}`).set(
      'Authorization',
      `Bearer ${token}`,
    );
  };
  return {
    preview: (rows: object[]) => call('post', '/preview').send({ rows }),
    commit: (rows: object[], mode: 'DRAFTS' | 'SCHEDULE_READY' = 'DRAFTS') =>
      call('post', '').send({ fileName: 'pauta-janeiro.csv', mode, rows }),
    list: () => call('get', ''),
    undo: (importId: string) => call('post', `/${importId}/undo`),
  };
}

async function newAccount(
  locationId: string,
  platform: SocialPlatform,
  name: string,
  username: string | null,
  status: SocialAccountStatus = 'ACTIVE',
) {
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
      name,
      username,
      status,
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
  return account.id;
}

/** Dia `days` à frente em DD/MM/AAAA, no fuso da sub-conta (São Paulo). */
const dayAhead = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

let line = 1;
const row = (extra: Partial<Record<string, string>> = {}) => ({
  line: ++line,
  date: dayAhead(20),
  time: '09:30',
  accounts: '@clinicasorriso',
  caption: 'Dica de saúde bucal',
  firstComment: '',
  format: '',
  ...extra,
});

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  await redis.flushdb();
  app = await createTestApi();
  await whenRedisReady(app.get(REDIS));
});

beforeEach(async () => {
  await redis.flushdb();
  line = 1;
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  // Facebook e Instagram com o mesmo nome: pelo nome é ambíguo, pelo @usuário não.
  facebook = await newAccount(ids.locationA1, 'FACEBOOK', 'Clínica Sorriso', 'clinicasorriso');
  instagram = await newAccount(ids.locationA1, 'INSTAGRAM', 'Clínica Sorriso', 'sorriso.ig');
  await newAccount(ids.locationA1, 'TIKTOK', 'Conta Antiga', 'antiga', 'DISCONNECTED');
  await newAccount(ids.locationA2, 'FACEBOOK', 'Outra Clínica', 'outraclinica');
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
});

describe('[LOP-04.2] revisão das linhas', () => {
  it('[LOP-04.2] cada linha volta com o resultado e o erro em pt-BR por campo', async () => {
    const api = await as('EDITOR');
    const rows = [
      row({ accounts: '@SORRISO.IG | @clinicasorriso', format: 'Foto' }),
      row({ date: '31/02/2027', time: '25:00' }),
      row({ date: '01/01/2020' }),
      row({ accounts: 'clinica sorriso' }),
      row({ accounts: 'Conta Antiga|Outra Clínica|' }),
      row({ accounts: '' }),
      row({ format: 'gif' }),
      row({ format: 'texto', accounts: '@sorriso.ig' }),
      row({ accounts: '@sorriso.ig', caption: 'a'.repeat(2201), firstComment: 'b'.repeat(2300) }),
      row({ accounts: 'sorriso.ig|@clinicasorriso' }),
    ];
    const res = await api.preview(rows);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const out = (res.body as ImportPreviewResponse).rows;
    expect(out.map((r) => r.line)).toEqual(rows.map((r) => r.line));
    const fields = (index: number) => out[index]!.errors.map((e) => e.field);

    // Válida: contas por @usuário sem diferenciar maiúsculas; o formato pedido vale para as duas redes.
    expect(out[0]).toMatchObject({ ok: true, errors: [], format: 'PHOTO' });
    expect(out[0]!.accountIds.sort()).toEqual([facebook, instagram].sort());
    expect(out[0]!.at).not.toBeNull();

    expect(out[1]).toMatchObject({ ok: false, at: null });
    expect(fields(1)).toEqual(['date', 'time']);
    expect(out[1]!.errors[0]!.message).toContain('DD/MM/AAAA');

    expect(fields(2)).toEqual(['date']);
    expect(out[2]!.errors[0]!.message).toContain('já passaram');

    expect(out[3]!.errors).toEqual([
      { field: 'accounts', message: expect.stringContaining('mais de uma conta') },
    ]);
    // Desconectada e de outra sub-conta não são encontradas.
    expect(out[4]!.errors.map((e) => e.message)).toEqual([
      expect.stringContaining('"Conta Antiga" não encontrada'),
      expect.stringContaining('"Outra Clínica" não encontrada'),
    ]);
    expect(out[5]!.errors).toEqual([{ field: 'accounts', message: 'Informe ao menos uma conta' }]);
    expect(out[6]).toMatchObject({ ok: false, format: null });
    expect(fields(6)).toEqual(['format']);
    expect(out[7]!.errors).toEqual([{ field: 'format', message: 'O Instagram não aceita texto por aqui' }]);
    expect(fields(8)).toEqual(['caption', 'firstComment']);
    expect(out[9]).toMatchObject({ ok: true, format: null });
  });

  it('[LOP-04.2] formato do Facebook sem suporte aparece no campo formato', async () => {
    const api = await as('EDITOR');
    const res = await api.preview([row({ format: 'reel' })]);
    expect((res.body as ImportPreviewResponse).rows[0]!.errors).toEqual([
      { field: 'format', message: 'O Facebook não aceita reel por aqui' },
    ]);
  });

  it('[LOP-05.1] VIEWER não valida importação (403 FORBIDDEN)', async () => {
    const res = await (await as('VIEWER')).preview([row()]);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });
});

describe('[LOP-04.4] confirmar a importação', () => {
  it('[LOP-04.4][LOP-04.5] modo Rascunhos: um rascunho por linha, com dia e hora planejados e a importação', async () => {
    const api = await as('EDITOR');
    const rows = [
      row({ firstComment: 'Agende sua consulta' }),
      row({ accounts: '@sorriso.ig|@clinicasorriso', date: dayAhead(30), time: '18:00' }),
    ];
    const preview = (await api.preview(rows)).body as ImportPreviewResponse;
    const res = await api.commit(rows);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const body = res.body as ImportCommitResponse;
    expect(body).toEqual({ importId: expect.any(String), created: 2, scheduled: 0, drafts: 2 });

    const record = await db.postImport.findUniqueOrThrow({ where: { id: body.importId } });
    expect(record).toMatchObject({
      locationId: ids.locationA1,
      fileName: 'pauta-janeiro.csv',
      mode: 'DRAFTS',
      rowCount: 2,
      createdCount: 2,
      scheduledCount: 0,
      createdBy: userId,
      undoneAt: null,
    });
    const posts = await db.post.findMany({
      where: { importId: body.importId },
      include: { targets: true },
      orderBy: { plannedAt: 'asc' },
    });
    expect(posts).toHaveLength(2);
    expect(posts.map((p) => p.plannedAt?.toISOString())).toEqual(preview.rows.map((r) => r.at));
    expect(posts[0]).toMatchObject({ status: 'DRAFT', caption: 'Dica de saúde bucal' });
    expect(posts[0]!.firstComment).toBe('Agende sua consulta');
    // Formato vazio = padrão de cada rede.
    expect(posts[1]!.targets.map((t) => [t.platform, t.format, t.status]).sort()).toEqual([
      ['FACEBOOK', 'TEXT', 'DRAFT'],
      ['INSTAGRAM', 'PHOTO', 'DRAFT'],
    ]);
  });

  it('[LOP-04.4] Agendar os prontos: Facebook texto agenda; Instagram sem mídia fica rascunho', async () => {
    const api = await as('MANAGER');
    const rows = [row(), row({ accounts: '@sorriso.ig' })];
    const res = await api.commit(rows, 'SCHEDULE_READY');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const body = res.body as ImportCommitResponse;
    expect(body).toMatchObject({ created: 2, scheduled: 1, drafts: 1 });
    const posts = await db.post.findMany({ where: { importId: body.importId }, include: { targets: true } });
    const byPlatform = Object.fromEntries(posts.map((p) => [p.targets[0]!.platform, p]));
    expect(byPlatform.FACEBOOK).toMatchObject({ status: 'SCHEDULED' });
    expect(byPlatform.FACEBOOK!.scheduledAt).toEqual(byPlatform.FACEBOOK!.plannedAt);
    expect(byPlatform.INSTAGRAM).toMatchObject({ status: 'DRAFT', scheduledAt: null });
    expect(byPlatform.INSTAGRAM!.plannedAt).not.toBeNull();
    expect(await db.postImport.findUniqueOrThrow({ where: { id: body.importId } })).toMatchObject({
      mode: 'SCHEDULE_READY',
      createdCount: 2,
      scheduledCount: 1,
    });
  });

  it('[LOP-04.4] linha inválida na confirmação → 422 IMPORT_INVALID_ROWS e nada é criado', async () => {
    const api = await as('EDITOR');
    const res = await api.commit([row(), row({ accounts: 'ninguém' })]);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IMPORT_INVALID_ROWS');
    expect(res.body.error.details.rows).toEqual([
      expect.objectContaining({
        line: 3,
        ok: false,
        errors: [expect.objectContaining({ field: 'accounts' })],
      }),
    ]);
    expect(await db.postImport.count({ where: { locationId: ids.locationA1 } })).toBe(0);
    expect(await db.post.count({ where: { locationId: ids.locationA1 } })).toBe(0);
  });

  it('[LOP-05.1] EDITOR em Agendar os prontos → 403 FORBIDDEN, sem criar nada', async () => {
    const api = await as('EDITOR');
    const res = await api.commit([row()], 'SCHEDULE_READY');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(await db.postImport.count({ where: { locationId: ids.locationA1 } })).toBe(0);
    expect(await db.post.count({ where: { locationId: ids.locationA1 } })).toBe(0);
  });

  it('[LOP-04.4] a legenda não vai para a auditoria', async () => {
    const api = await as('EDITOR');
    await api.commit([row({ caption: 'Texto-secreto-da-legenda' })]);
    const logs = await db.auditLog.findMany({ where: { locationId: ids.locationA1 } });
    expect(logs.map((l) => l.action)).toContain('post.created');
    expect(JSON.stringify(logs)).not.toContain('Texto-secreto-da-legenda');
  });
});

describe('[LOP-04.5] importações recentes', () => {
  it('[LOP-04.5] lista as 20 mais recentes da sub-conta, com quem importou', async () => {
    const base = Date.now();
    await db.postImport.createMany({
      data: Array.from({ length: 21 }, (_, index) => ({
        locationId: ids.locationA1,
        fileName: `pauta-${index}.csv`,
        mode: 'DRAFTS' as const,
        rowCount: index,
        createdCount: index,
        scheduledCount: 0,
        createdBy: userId,
        createdAt: new Date(base - (21 - index) * 60_000),
      })),
    });
    await db.postImport.create({
      data: {
        locationId: ids.locationA2,
        fileName: 'de-outra.csv',
        mode: 'DRAFTS',
        rowCount: 1,
        createdCount: 1,
        scheduledCount: 0,
        createdBy: userId,
      },
    });
    const res = await (await as('VIEWER')).list();
    expect(res.status).toBe(200);
    const { items } = res.body as ImportListResponse;
    expect(items).toHaveLength(20);
    expect(items.map((i) => i.fileName)).toEqual(
      Array.from({ length: 20 }, (_, index) => `pauta-${20 - index}.csv`),
    );
    expect(items[0]).toMatchObject({
      mode: 'DRAFTS',
      rowCount: 20,
      createdCount: 20,
      scheduledCount: 0,
      undoneAt: null,
      createdBy: { id: userId, name: expect.any(String) },
    });
  });
});

describe('[LOP-04.6] desfazer a importação', () => {
  it('[LOP-04.6] apaga o que não saiu, mantém o publicado e conta os dois', async () => {
    const api = await as('MANAGER');
    const rows = [row(), row({ date: dayAhead(21) }), row({ accounts: '@sorriso.ig' })];
    const { importId } = (await api.commit(rows, 'SCHEDULE_READY')).body as ImportCommitResponse;
    const posts = await db.post.findMany({ where: { importId }, include: { targets: true } });
    // Um dos agendados já saiu e foi publicado.
    const published = posts.find((p) => p.status === 'SCHEDULED')!;
    await db.postTarget.updateMany({
      where: { postId: published.id },
      data: { status: 'PUBLISHED', publishedAt: new Date(), externalId: 'fb-1' },
    });

    const res = await api.undo(importId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body as ImportUndoResponse).toEqual({ removed: 2, kept: 1 });
    const after = await db.post.findMany({ where: { importId } });
    expect(after.filter((p) => p.deletedAt === null).map((p) => p.id)).toEqual([published.id]);
    expect((await db.postImport.findUniqueOrThrow({ where: { id: importId } })).undoneAt).not.toBeNull();
    // O agendado foi cancelado antes de apagar (fluxo de `remove`).
    const removedTargets = await db.postTarget.findMany({
      where: { postId: { in: after.filter((p) => p.deletedAt).map((p) => p.id) } },
    });
    expect(removedTargets.every((t) => t.status === 'CANCELED' || t.status === 'DRAFT')).toBe(true);

    const again = await api.undo(importId);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('IMPORT_ALREADY_UNDONE');
  });

  it('[LOP-04.6][LOP-05.1] EDITOR desfaz importação de rascunhos', async () => {
    const api = await as('EDITOR');
    const { importId } = (await api.commit([row(), row()])).body as ImportCommitResponse;
    const res = await api.undo(importId);
    expect(res.body).toEqual({ removed: 2, kept: 0 });
  });

  it('[LOP-05.1] EDITOR não desfaz importação com post agendado (403), e nada muda', async () => {
    const { importId } = (await (await as('MANAGER')).commit([row()], 'SCHEDULE_READY'))
      .body as ImportCommitResponse;
    const res = await (await as('EDITOR')).undo(importId);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(await db.post.count({ where: { importId, deletedAt: null } })).toBe(1);
    expect((await db.postImport.findUniqueOrThrow({ where: { id: importId } })).undoneAt).toBeNull();
  });
});

describe('[LOP-04.6] desfazer com envio e commit concorrentes', () => {
  type UndoPost = (locationId: string, postId: string, editorOnly: boolean) => Promise<string>;
  /** Espiona o passo por post do desfazer (privado), que roda depois da leitura sem trava. */
  const spyUndoPost = () => {
    const service = app.get(ImportsService) as unknown as { undoPost: UndoPost };
    const original = service.undoPost.bind(service);
    return { spy: vi.spyOn(service, 'undoPost'), original };
  };

  it('[LOP-04.6] post publicado entre a leitura e o apagar fica em kept, sem cancelar o outro destino', async () => {
    const api = await as('MANAGER');
    // Um post com dois destinos (Facebook agendado e Instagram rascunho) e um rascunho só do Facebook.
    const rows = [row({ accounts: '@clinicasorriso|@sorriso.ig' }), row({ date: dayAhead(21) })];
    const { importId } = (await api.commit(rows)).body as ImportCommitResponse;
    const posts = await db.post.findMany({ where: { importId }, include: { targets: true } });
    const both = posts.find((p) => p.targets.length === 2)!;
    const fbTarget = both.targets.find((t) => t.platform === 'FACEBOOK')!;
    // O Instagram sem mídia não agenda: só o destino do Facebook fica agendado.
    await db.postTarget.update({
      where: { id: fbTarget.id },
      data: { status: 'SCHEDULED', runAt: new Date(Date.now() + 3_600_000), statusChangedAt: new Date() },
    });

    const { spy, original } = spyUndoPost();
    spy.mockImplementationOnce(async (...args) => {
      // O dispatcher publica o destino do Facebook depois da leitura do desfazer.
      await db.postTarget.update({
        where: { id: fbTarget.id },
        data: { status: 'PUBLISHED', publishedAt: new Date(), externalId: 'fb-race' },
      });
      return original(...args);
    });

    const res = await api.undo(importId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body as ImportUndoResponse).toEqual({ removed: 1, kept: 1 });
    expect(spy).toHaveBeenCalledTimes(2);
    const after = await db.post.findUniqueOrThrow({ where: { id: both.id }, include: { targets: true } });
    expect(after.deletedAt).toBeNull();
    // O destino que não saiu continua como estava: nada foi cancelado no post que fica.
    expect(after.targets.map((t) => [t.platform, t.status]).sort()).toEqual([
      ['FACEBOOK', 'PUBLISHED'],
      ['INSTAGRAM', 'DRAFT'],
    ]);
    const other = posts.find((p) => p.id !== both.id)!;
    expect((await db.post.findUniqueOrThrow({ where: { id: other.id } })).deletedAt).not.toBeNull();
  });

  it('[LOP-04.6] falha no meio devolve a importação e o desfazer pode ser repetido', async () => {
    const api = await as('EDITOR');
    const { importId } = (await api.commit([row(), row(), row()])).body as ImportCommitResponse;
    const { spy, original } = spyUndoPost();
    spy.mockImplementationOnce((...args) => original(...args));
    spy.mockImplementationOnce(() => Promise.reject(new Error('falha simulada')));

    const failed = await api.undo(importId);
    expect(failed.status).toBe(500);
    expect((await db.postImport.findUniqueOrThrow({ where: { id: importId } })).undoneAt).toBeNull();
    expect(await db.post.count({ where: { importId, deletedAt: null } })).toBe(2);

    const again = await api.undo(importId);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body).toEqual({ removed: 2, kept: 0 });
    expect(await db.post.count({ where: { importId, deletedAt: null } })).toBe(0);
    expect((await db.postImport.findUniqueOrThrow({ where: { id: importId } })).undoneAt).not.toBeNull();
  });

  it('[LOP-04.6] cada post é ligado à importação ao nascer, antes do fim do commit', async () => {
    const api = await as('MANAGER');
    const posts = app.get(PostsService);
    const schedule = posts.schedule.bind(posts);
    const linkedAtSchedule: number[] = [];
    vi.spyOn(posts, 'schedule').mockImplementation(async (...args) => {
      // O agendamento roda antes das contagens finais: os posts já precisam estar ligados.
      linkedAtSchedule.push(
        await db.post.count({ where: { locationId: ids.locationA1, importId: { not: null } } }),
      );
      return schedule(...args);
    });
    const res = await api.commit([row(), row(), row()], 'SCHEDULE_READY');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(linkedAtSchedule).toEqual([3, 3, 3]);
  });

  it('[LOP-04.6] desfeita durante o commit: o commit para e nenhum post fica solto', async () => {
    const api = await as('EDITOR');
    const posts = app.get(PostsService);
    const create = posts.create.bind(posts);
    let undone = false;
    vi.spyOn(posts, 'create').mockImplementation(async (...args) => {
      const created = await create(...args);
      if (!undone) {
        undone = true;
        // Um desfazer reivindica a importação logo depois do primeiro post nascer.
        await db.postImport.updateMany({
          where: { locationId: ids.locationA1 },
          data: { undoneAt: new Date() },
        });
      }
      return created;
    });
    const rows = Array.from({ length: 12 }, () => row());
    const res = await api.commit(rows);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const body = res.body as ImportCommitResponse;
    expect(body.created).toBe(0);
    expect(posts.create).toHaveBeenCalled();
    expect((posts.create as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBeLessThan(12);
    // Os criados depois da reivindicação foram apagados; nada vivo fora da importação.
    expect(await db.post.count({ where: { locationId: ids.locationA1, deletedAt: null } })).toBe(0);
    expect(await db.postImport.findUniqueOrThrow({ where: { id: body.importId } })).toMatchObject({
      createdCount: 0,
      scheduledCount: 0,
    });
  });
});

describe('[LOP-04.2] linha repetida', () => {
  it('[LOP-04.2] line repetido na prévia e na confirmação → 400 VALIDATION_ERROR', async () => {
    const api = await as('EDITOR');
    const first = row();
    const dup = { ...row({ caption: 'Outra legenda' }), line: first.line };
    const preview = await api.preview([first, dup]);
    expect(preview.status).toBe(400);
    expect(preview.body.error.code).toBe('VALIDATION_ERROR');
    const commit = await api.commit([first, dup]);
    expect(commit.status).toBe(400);
    expect(await db.post.count({ where: { locationId: ids.locationA1 } })).toBe(0);
  });
});

describe('[LOP-05.2] isolamento', () => {
  it('[LOP-05.2] importação de outra sub-conta pela URL da A1 → 404 IMPORT_NOT_FOUND, sem tocar nela', async () => {
    const other = await db.postImport.create({
      data: {
        locationId: ids.locationA2,
        fileName: 'outra.csv',
        mode: 'DRAFTS',
        rowCount: 1,
        createdCount: 0,
        scheduledCount: 0,
        createdBy: userId,
      },
    });
    const res = await (await as('MANAGER')).undo(other.id);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('IMPORT_NOT_FOUND');
    expect((await db.postImport.findUniqueOrThrow({ where: { id: other.id } })).undoneAt).toBeNull();

    const missing = await (await as('MANAGER')).undo(randomUUID());
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('IMPORT_NOT_FOUND');
  });
});

describe('[LOP-05.3] limite', () => {
  it('[LOP-05.3] imports: o 11º pedido no minuto → 429 RATE_LIMITED com Retry-After', async () => {
    const api = await as('EDITOR');
    for (let i = 0; i < 10; i++) expect((await api.preview([row()])).status).toBe(200);
    const res = await api.preview([row()]);
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('[LOP-NF2] volume', () => {
  it('[LOP-NF2] importar 500 linhas termina em até 10 s', async () => {
    const api = await as('EDITOR');
    const rows = Array.from({ length: 500 }, (_, index) =>
      row({ accounts: '@sorriso.ig|@clinicasorriso', time: `${String(index % 24).padStart(2, '0')}:00` }),
    );
    const started = Date.now();
    const res = await api.commit(rows);
    const elapsed = Date.now() - started;
    expect(res.status, JSON.stringify(res.body).slice(0, 500)).toBe(201);
    expect(res.body).toMatchObject({ created: 500, drafts: 500 });
    expect(await db.post.count({ where: { importId: (res.body as ImportCommitResponse).importId } })).toBe(
      500,
    );
    expect(elapsed).toBeLessThanOrEqual(10_000);
  }, 60_000);
});
