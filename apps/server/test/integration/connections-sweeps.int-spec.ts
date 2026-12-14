/**
 * Varreduras do scheduler, saúde diária e avisos de vencimento (spec 01, tarefa 11), com
 * Postgres, Redis, RustFS e o adapter falso.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { REQUIRED_SCOPES, type SocialAuthProvider, type SocialPlatform } from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplicationContext } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import Redis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createScheduler, createWorker } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import type { FakeSocialProvider } from '../../src/integrations/social/fake.provider';
import { SocialProviderRegistry } from '../../src/integrations/social/provider-registry';
import { ProviderAuthError, ProviderTemporaryError } from '../../src/integrations/social/social-provider';
import { StorageAdapter } from '../../src/integrations/storage/storage.adapter';
import { ACCOUNT_DTO_SELECT, toAccountDto } from '../../src/modules/connections/account-dto';
import { sealCandidates } from '../../src/modules/connections/pending-candidates';
import { SOCIAL_AUTH_QUEUE, type SocialAuthJob } from '../../src/modules/connections/social-auth-queue';
import { SocialAuthProcessor } from '../../src/modules/connections/social-auth.processor';
import { ConnectionsSweepsService, HEALTH_SPREAD_MS } from '../../src/modules/scheduling/connections-sweeps';
import { LOCK_KEY } from '../../src/modules/scheduling/scheduler-keys';
import { MailQueue } from '../../src/modules/users/mail-queue';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

const PROVIDER_ENV = {
  META_APP_ID: '1234567890',
  META_APP_SECRET: 'segredo-do-app-meta-so-para-testes',
  META_FACEBOOK_CONFIG_ID: '1111',
  META_INSTAGRAM_CONFIG_ID: '2222',
  TIKTOK_CLIENT_KEY: 'tiktok-client-key',
  TIKTOK_CLIENT_SECRET: 'segredo-do-app-tiktok-so-para-testes',
  GOOGLE_CLIENT_ID: 'google-client-id',
  GOOGLE_CLIENT_SECRET: 'segredo-do-app-google-so-para-testes',
};
const TYPE: Record<
  SocialPlatform,
  'FACEBOOK_PAGE' | 'INSTAGRAM_BUSINESS' | 'TIKTOK_PROFILE' | 'YOUTUBE_CHANNEL'
> = {
  FACEBOOK: 'FACEBOOK_PAGE',
  INSTAGRAM: 'INSTAGRAM_BUSINESS',
  TIKTOK: 'TIKTOK_PROFILE',
  YOUTUBE: 'YOUTUBE_CHANNEL',
};
const PNG = Buffer.from('89504e470d0a1a0a-foto-nova', 'utf8');
const DAY = 86_400_000;

const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });
let db: PrismaClient;
let redis: Redis;
let ids: TenantFixture;
let creator: string;

const fromNow = (ms: number, now = new Date()) => new Date(now.getTime() + ms);
/** 12:00 em São Paulo: já passou das 05:00. */
const noonToday = () => new Date(`${new Date().toISOString().slice(0, 10)}T15:00:00Z`);

async function seedGrant(
  provider: SocialAuthProvider,
  opts: {
    locationId?: string;
    accessExpiresAt?: Date | null;
    reauthAt?: Date | null;
    status?: 'ACTIVE' | 'PENDING';
    pendingExpiresAt?: Date;
    pendingCandidatesEnc?: string;
  } = {},
) {
  return db.socialGrant.create({
    data: {
      locationId: opts.locationId ?? ids.locationA1,
      authProvider: provider,
      externalUserId: `pessoa-${randomUUID()}`,
      status: opts.status ?? 'ACTIVE',
      accessTokenEnc: cipher.encrypt('token-do-grant'),
      refreshTokenEnc: cipher.encrypt('refresh'),
      accessExpiresAt: opts.accessExpiresAt ?? null,
      reauthAt: opts.reauthAt ?? null,
      pendingExpiresAt: opts.pendingExpiresAt ?? null,
      pendingCandidatesEnc: opts.pendingCandidatesEnc ?? null,
      scopes: ['escopo'],
      createdByUserId: creator,
    },
  });
}

async function seedAccount(
  grant: { id: string; authProvider: SocialAuthProvider; locationId: string },
  platform: SocialPlatform,
  opts: {
    status?: 'ACTIVE' | 'NEEDS_REAUTH' | 'DISCONNECTED';
    externalId?: string;
    noticeCycle?: number;
  } = {},
) {
  const status = opts.status ?? 'ACTIVE';
  return db.socialAccount.create({
    data: {
      locationId: grant.locationId,
      grantId: status === 'DISCONNECTED' ? null : grant.id,
      platform,
      authProvider: grant.authProvider,
      type: TYPE[platform],
      externalId: opts.externalId ?? `ext-${randomUUID()}`,
      name: 'Nome antigo',
      status,
      statusChangedAt: new Date(),
      connectedAt: new Date(),
      noticeCycle: opts.noticeCycle ?? 0,
    },
  });
}

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
});

beforeEach(async () => {
  vi.restoreAllMocks();
  ids = await seedTenants(db);
  creator = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
});

afterAll(async () => {
  redis.disconnect();
  await db.$disconnect();
});

describe('varreduras do scheduler', () => {
  let scheduler: INestApplicationContext;
  let queue: Queue<SocialAuthJob>;
  const sweeps = () => scheduler.get(ConnectionsSweepsService);

  const queued = async (name: string) =>
    (await queue.getJobs(['waiting', 'delayed'])).filter((job) => job.name === name);
  /** Jobs de `name` só das linhas desta execução (o banco é compartilhado entre os arquivos). */
  const queuedFor = async (name: string, rowIds: string[]) =>
    (await queued(name)).filter(
      (job) =>
        rowIds.includes((job.data as { grantId?: string; accountId?: string }).grantId ?? '') ||
        rowIds.includes((job.data as { accountId?: string }).accountId ?? ''),
    );

  beforeAll(async () => {
    Object.assign(process.env, testEnv(PROVIDER_ENV));
    scheduler = await createScheduler();
    await sweeps().idle();
    // Outra "instância" fica com a trava: o laço deste scheduler não varre por conta própria.
    await redis.set(LOCK_KEY, 'outra-instancia', 'PX', 10 * 60_000);
    queue = scheduler.get<Queue<SocialAuthJob>>(getQueueToken(SOCIAL_AUTH_QUEUE));
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    const keys = await redis.keys('scheduler:social-*');
    if (keys.length > 0) await redis.del(...keys);
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await scheduler.close();
    await redis.del(LOCK_KEY);
  });

  it('[CON-05.1][CON-NF5] renovação: só TikTok na janela de 1 h e com conta ACTIVE, com o tenant', async () => {
    const now = new Date();
    const due = await seedGrant('TIKTOK', { accessExpiresAt: fromNow(30 * 60_000, now) });
    await seedAccount(due, 'TIKTOK');
    const later = await seedGrant('TIKTOK', { accessExpiresAt: fromNow(3 * 3_600_000, now) });
    await seedAccount(later, 'TIKTOK');
    const noActive = await seedGrant('TIKTOK', { accessExpiresAt: fromNow(10 * 60_000, now) });
    await seedAccount(noActive, 'TIKTOK', { status: 'NEEDS_REAUTH' });
    // Google renova no uso; Meta não renova.
    const google = await seedGrant('GOOGLE', { accessExpiresAt: fromNow(60_000, now) });
    await seedAccount(google, 'YOUTUBE');
    const inB = await seedGrant('TIKTOK', {
      locationId: ids.locationB1,
      accessExpiresAt: fromNow(10 * 60_000, now),
    });
    await seedAccount(inB, 'TIKTOK');

    await sweeps().runIfDue(now);

    const jobs = await queuedFor('token-refresh', [due.id, later.id, noActive.id, google.id, inB.id]);
    expect(jobs.map((j) => j.data).sort((a, b) => a.locationId!.localeCompare(b.locationId!))).toEqual(
      [
        { agencyId: ids.agencyA, locationId: ids.locationA1, grantId: due.id },
        { agencyId: ids.agencyB, locationId: ids.locationB1, grantId: inB.id },
      ].sort((a, b) => a.locationId.localeCompare(b.locationId)),
    );
    for (const job of jobs) expect(job.id).not.toContain(':');
  });

  it('[CON-05.3] reauth_at no passado com conta ACTIVE → mark-expired', async () => {
    const now = new Date();
    const expired = await seedGrant('META_FACEBOOK', { reauthAt: fromNow(-60_000, now) });
    await seedAccount(expired, 'FACEBOOK');
    const expiredOff = await seedGrant('META_FACEBOOK', { reauthAt: fromNow(-60_000, now) });
    await seedAccount(expiredOff, 'FACEBOOK', { status: 'NEEDS_REAUTH' });
    const valid = await seedGrant('META_FACEBOOK', { reauthAt: fromNow(DAY, now) });
    await seedAccount(valid, 'FACEBOOK');

    await sweeps().runIfDue(now);

    const jobs = await queuedFor('mark-expired', [expired.id, expiredOff.id, valid.id]);
    expect(jobs.map((j) => j.data)).toEqual([
      { agencyId: ids.agencyA, locationId: ids.locationA1, grantId: expired.id },
    ]);
  });

  it('[CON-01.8] grant PENDING vencido → pending-grant-cleanup', async () => {
    const now = new Date();
    const old = await seedGrant('META_FACEBOOK', { status: 'PENDING', pendingExpiresAt: fromNow(-1, now) });
    const fresh = await seedGrant('META_FACEBOOK', {
      status: 'PENDING',
      pendingExpiresAt: fromNow(10 * 60_000, now),
    });

    await sweeps().runIfDue(now);

    const jobs = await queuedFor('pending-grant-cleanup', [old.id, fresh.id]);
    expect(jobs.map((j) => j.data)).toEqual([
      { agencyId: ids.agencyA, locationId: ids.locationA1, grantId: old.id },
    ]);
  });

  it('[CON-06.2] avisos: 7 dias e 1 dia com o marco certo; com ≤ 1 dia só o de 1 dia', async () => {
    const now = new Date();
    const g7 = await seedGrant('META_INSTAGRAM', { reauthAt: fromNow(5 * DAY, now) });
    const a7 = await seedAccount(g7, 'INSTAGRAM');
    const g1 = await seedGrant('META_INSTAGRAM', { reauthAt: fromNow(12 * 3_600_000, now) });
    const a1 = await seedAccount(g1, 'INSTAGRAM');
    const far = await seedGrant('META_INSTAGRAM', { reauthAt: fromNow(20 * DAY, now) });
    const aFar = await seedAccount(far, 'INSTAGRAM');
    const auto = await seedGrant('META_FACEBOOK', { reauthAt: null });
    const aAuto = await seedAccount(auto, 'FACEBOOK');
    const off = await seedAccount(g7, 'FACEBOOK', { status: 'NEEDS_REAUTH' });

    await sweeps().runIfDue(now);

    const jobs = await queuedFor('expiry-notice', [a7.id, a1.id, aFar.id, aAuto.id, off.id]);
    const data = jobs.map((j) => j.data as { kind: string });
    expect(data.sort((a, b) => a.kind.localeCompare(b.kind))).toEqual([
      { agencyId: ids.agencyA, locationId: ids.locationA1, accountId: a1.id, kind: 'EXPIRY_1D' },
      { agencyId: ids.agencyA, locationId: ids.locationA1, accountId: a7.id, kind: 'EXPIRY_7D' },
    ]);
  });

  it('[CON-06.4] uma vez por marca de 10 min; a próxima marca varre de novo', async () => {
    const now = new Date();
    const grant = await seedGrant('META_FACEBOOK', { reauthAt: fromNow(-60_000, now) });
    await seedAccount(grant, 'FACEBOOK');

    await sweeps().runIfDue(now);
    await sweeps().runIfDue(fromNow(1_000, now));
    expect(await queuedFor('mark-expired', [grant.id])).toHaveLength(1);

    await sweeps().runIfDue(fromNow(10 * 60_000, now));
    expect(await queuedFor('mark-expired', [grant.id])).toHaveLength(2);
  });

  it('[CON-05.5][CON-NF6] diária às 05:00: uma verificação por conta ACTIVE, espalhada em até 60 min', async () => {
    const now = noonToday();
    const grant = await seedGrant('META_FACEBOOK');
    const active = await seedAccount(grant, 'FACEBOOK');
    const activeB = await seedAccount(await seedGrant('TIKTOK', { locationId: ids.locationB1 }), 'TIKTOK');
    const reauth = await seedAccount(grant, 'INSTAGRAM', { status: 'NEEDS_REAUTH' });
    const ids3 = [active.id, activeB.id, reauth.id];

    await sweeps().runIfDue(now);
    await sweeps().runIfDue(fromNow(11 * 60_000, now)); // outra marca de 10 min, mesmo dia

    const jobs = await queuedFor('account-health', ids3);
    expect(jobs.map((j) => j.data.locationId).sort()).toEqual([ids.locationA1, ids.locationB1].sort());
    expect(jobs.map((j) => (j.data as { accountId: string }).accountId).sort()).toEqual(
      [active.id, activeB.id].sort(),
    );
    for (const job of jobs) {
      expect(job.opts.delay ?? 0).toBeLessThan(HEALTH_SPREAD_MS);
      expect(job.opts.attempts).toBe(5);
      expect(JSON.stringify(job.data)).not.toMatch(/token/i);
    }

    // Antes das 05:00 do dia seguinte não repete; depois, sim.
    await sweeps().runIfDue(fromNow(DAY - 8 * 3_600_000, now)); // 04:00 local do dia seguinte
    expect(await queuedFor('account-health', ids3)).toHaveLength(2);
    await sweeps().runIfDue(fromNow(DAY, now));
    expect(await queuedFor('account-health', ids3)).toHaveLength(4);
  });

  it('[CON-05.5] falha ao enfileirar não grava a marca: o ciclo seguinte tenta de novo', async () => {
    const now = new Date();
    const grant = await seedGrant('META_FACEBOOK', { reauthAt: fromNow(-60_000, now) });
    await seedAccount(grant, 'FACEBOOK');
    const add = vi.spyOn(queue, 'add').mockRejectedValueOnce(new Error('redis fora'));
    await sweeps().runIfDue(now);
    add.mockRestore();
    await sweeps().runIfDue(now);
    expect(await queuedFor('mark-expired', [grant.id])).toHaveLength(1);
  });
});

describe('jobs no worker', () => {
  let worker: INestApplicationContext;
  let pictures: Server;
  let picturesUrl: string;

  const fake = (provider: SocialAuthProvider) =>
    worker.get(SocialProviderRegistry).get(provider) as FakeSocialProvider;
  const run = (name: string, data: Record<string, unknown>, locationId = ids.locationA1) =>
    worker.get(SocialAuthProcessor).process({
      id: randomUUID(),
      name,
      data: { agencyId: locationId === ids.locationB1 ? ids.agencyB : ids.agencyA, locationId, ...data },
    } as Job<SocialAuthJob>);
  const spyNotices = () => vi.spyOn(worker.get(MailQueue), 'enqueueConnectionNotice').mockResolvedValue();
  const account = (id: string) => db.socialAccount.findUniqueOrThrow({ where: { id } });
  const objectExists = async (key: string) =>
    (await fetch(`${inject('mediaPublicUrl')}/${key}`)).status === 200;

  beforeAll(async () => {
    Object.assign(process.env, testEnv(PROVIDER_ENV));
    worker = await createWorker();
    await whenRedisReady(worker.get(REDIS));
    pictures = createServer((req, res) => {
      if (req.url === '/foto.png') res.writeHead(200, { 'Content-Type': 'image/png' }).end(PNG);
      else res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => pictures.listen(0, '127.0.0.1', resolve));
    picturesUrl = `http://127.0.0.1:${(pictures.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    for (const provider of ['META_FACEBOOK', 'META_INSTAGRAM', 'TIKTOK', 'GOOGLE'] as const) {
      fake(provider).reset();
    }
  });

  afterAll(async () => {
    await worker.close();
    await new Promise((resolve) => pictures.close(resolve));
  });

  describe('[CON-05.5] account-health', () => {
    it('[CON-05.5][CON-04.4] atualiza nome, foto, reauth_at e last_checked_at', async () => {
      const grant = await seedGrant('META_FACEBOOK');
      const page = await seedAccount(grant, 'FACEBOOK', { externalId: 'fake-facebook' });
      const reauthAt = fromNow(40 * DAY);
      fake('META_FACEBOOK').grant.reauthAt = reauthAt;
      fake('META_FACEBOOK').candidates[0] = {
        ...fake('META_FACEBOOK').candidates[0]!,
        name: 'Nome novo',
        username: 'nome.novo',
        pictureUrl: `${picturesUrl}/foto.png`,
      };

      await run('account-health', { accountId: page.id });

      const after = await account(page.id);
      const key = `locations/${ids.locationA1}/social-accounts/${page.id}/avatar`;
      expect(after).toMatchObject({
        status: 'ACTIVE',
        name: 'Nome novo',
        username: 'nome.novo',
        avatarKey: key,
      });
      expect(after.lastCheckedAt).not.toBeNull();
      expect(await objectExists(key)).toBe(true);
      expect((await db.socialGrant.findUniqueOrThrow({ where: { id: grant.id } })).reauthAt).toEqual(
        reauthAt,
      );
      const call = fake('META_FACEBOOK').calls.find((c) => c.method === 'checkAccount')!;
      expect(call.input).toMatchObject({ platform: 'FACEBOOK', externalId: 'fake-facebook' });
    });

    it('[CMP-11.5] grava os escopos lidos: com a permissão de comentar, canComment passa a valer', async () => {
      const grant = await seedGrant('META_FACEBOOK');
      const page = await seedAccount(grant, 'FACEBOOK', { externalId: 'fake-facebook' });
      const dto = async () =>
        toAccountDto(
          await db.socialAccount.findUniqueOrThrow({ where: { id: page.id }, select: ACCOUNT_DTO_SELECT }),
          'https://media.exemplo.test',
        );
      expect((await dto()).canComment).toBe(false);

      const granted = [...REQUIRED_SCOPES.META_FACEBOOK, 'pages_manage_engagement'];
      fake('META_FACEBOOK').grant.scopes = granted;
      await run('account-health', { accountId: page.id });

      expect((await db.socialGrant.findUniqueOrThrow({ where: { id: grant.id } })).scopes).toEqual(granted);
      expect(await dto()).toMatchObject({ status: 'ACTIVE', canComment: true });

      // Permissão de comentar retirada: a conta continua ACTIVE (não é obrigatória), só sem comentar.
      fake('META_FACEBOOK').grant.scopes = [...REQUIRED_SCOPES.META_FACEBOOK];
      await run('account-health', { accountId: page.id });
      expect(await dto()).toMatchObject({ status: 'ACTIVE', canComment: false });
    });

    it('[CON-05.3] escopo removido → NEEDS_REAUTH com PERMISSION_REMOVED e aviso', async () => {
      const enqueue = spyNotices();
      const grant = await seedGrant('META_FACEBOOK');
      const page = await seedAccount(grant, 'FACEBOOK', { externalId: 'fake-facebook' });
      fake('META_FACEBOOK').grant.scopes = ['pages_show_list'];

      await run('account-health', { accountId: page.id });

      expect(await account(page.id)).toMatchObject({
        status: 'NEEDS_REAUTH',
        statusReason: 'PERMISSION_REMOVED',
        name: 'Nome antigo',
      });
      expect(enqueue).toHaveBeenCalledOnce();
      expect(enqueue.mock.calls[0]![0]).toMatchObject({ accountId: page.id, kind: 'NEEDS_REAUTH' });
    });

    it('[CON-05.3] conta ausente para o login → NEEDS_REAUTH com ACCOUNT_UNAVAILABLE', async () => {
      spyNotices();
      const grant = await seedGrant('META_INSTAGRAM');
      const ig = await seedAccount(grant, 'INSTAGRAM', { externalId: 'fake-instagram' });
      fake('META_INSTAGRAM').failNext('checkAccount', new ProviderAuthError('ACCOUNT_UNAVAILABLE'));

      await run('account-health', { accountId: ig.id });

      expect(await account(ig.id)).toMatchObject({
        status: 'NEEDS_REAUTH',
        statusReason: 'ACCOUNT_UNAVAILABLE',
      });
    });

    it('[CON-05.2] erro temporário não muda nada e o job falha para tentar de novo', async () => {
      const enqueue = spyNotices();
      const grant = await seedGrant('META_FACEBOOK');
      const page = await seedAccount(grant, 'FACEBOOK', { externalId: 'fake-facebook' });
      fake('META_FACEBOOK').failNext('checkAccount', new ProviderTemporaryError('SERVER_ERROR'));

      await expect(run('account-health', { accountId: page.id })).rejects.toBeInstanceOf(
        ProviderTemporaryError,
      );

      expect(await account(page.id)).toMatchObject({
        status: 'ACTIVE',
        name: 'Nome antigo',
        lastCheckedAt: null,
      });
      expect(enqueue).not.toHaveBeenCalled();
    });

    it('[CON-05.1] Google com acesso vencido renova antes de verificar', async () => {
      const grant = await seedGrant('GOOGLE', { accessExpiresAt: fromNow(-60_000) });
      const channel = await seedAccount(grant, 'YOUTUBE', { externalId: 'fake-youtube' });
      fake('GOOGLE').grant.accessExpiresAt = fromNow(3_600_000);

      await run('account-health', { accountId: channel.id });

      expect(fake('GOOGLE').calls.map((c) => c.method)).toEqual(['refresh', 'checkAccount']);
      const checked = fake('GOOGLE').calls[1]!.input as { grant: { accessToken: string } };
      expect(checked.grant.accessToken).toBe('fake-access-token');
      expect((await account(channel.id)).lastCheckedAt).not.toBeNull();
    });

    it('[CON-05.4] conta que deixou de estar ACTIVE não é verificada', async () => {
      const grant = await seedGrant('META_FACEBOOK');
      const page = await seedAccount(grant, 'FACEBOOK', { status: 'NEEDS_REAUTH' });
      await run('account-health', { accountId: page.id });
      expect(fake('META_FACEBOOK').calls).toHaveLength(0);
    });

    it('[CON-11.4] job com a sub-conta errada no payload não enxerga a conta (RLS)', async () => {
      const grant = await seedGrant('META_FACEBOOK');
      const page = await seedAccount(grant, 'FACEBOOK', { externalId: 'fake-facebook' });
      await run('account-health', { accountId: page.id }, ids.locationB1);
      expect(fake('META_FACEBOOK').calls).toHaveLength(0);
      expect((await account(page.id)).lastCheckedAt).toBeNull();
    });
  });

  describe('[CON-05.3] mark-expired', () => {
    it('[CON-05.3] reauth_at no passado → TOKEN_EXPIRED nas contas ACTIVE do grant; no futuro, nada', async () => {
      const enqueue = spyNotices();
      const expired = await seedGrant('META_INSTAGRAM', { reauthAt: fromNow(-60_000) });
      const ig = await seedAccount(expired, 'INSTAGRAM');
      const valid = await seedGrant('META_INSTAGRAM', { reauthAt: fromNow(DAY) });
      const igValid = await seedAccount(valid, 'INSTAGRAM');

      await run('mark-expired', { grantId: expired.id });
      await run('mark-expired', { grantId: valid.id });

      expect(await account(ig.id)).toMatchObject({ status: 'NEEDS_REAUTH', statusReason: 'TOKEN_EXPIRED' });
      expect((await account(igValid.id)).status).toBe('ACTIVE');
      expect(enqueue).toHaveBeenCalledOnce();
      expect(
        await db.auditLog.count({ where: { entityId: ig.id, action: 'social_account.needs_reauth' } }),
      ).toBe(1);
    });
  });

  describe('[CON-06.2] expiry-notice', () => {
    it('[CON-06.2][CON-06.4] 7 dias e 1 dia uma vez cada, inclusive com o job repetido depois de um reinício', async () => {
      const enqueue = spyNotices();
      const grant = await seedGrant('META_INSTAGRAM', { reauthAt: fromNow(5 * DAY) });
      const ig = await seedAccount(grant, 'INSTAGRAM');

      await run('expiry-notice', { accountId: ig.id, kind: 'EXPIRY_7D' });
      await worker.get(REDIS).flushdb(); // marcas do Redis perdidas: a Regra 7 está no banco
      await run('expiry-notice', { accountId: ig.id, kind: 'EXPIRY_7D' });
      expect(enqueue).toHaveBeenCalledOnce();

      await db.socialGrant.update({ where: { id: grant.id }, data: { reauthAt: fromNow(20 * 3_600_000) } });
      await run('expiry-notice', { accountId: ig.id, kind: 'EXPIRY_1D' });
      await run('expiry-notice', { accountId: ig.id, kind: 'EXPIRY_1D' });

      expect(enqueue).toHaveBeenCalledTimes(2);
      expect(enqueue.mock.calls.map(([payload]) => payload.kind)).toEqual(['EXPIRY_7D', 'EXPIRY_1D']);
      expect(enqueue.mock.calls[1]![0]).toEqual({
        agencyId: ids.agencyA,
        locationId: ids.locationA1,
        accountId: ig.id,
        kind: 'EXPIRY_1D',
      });
      expect(await db.socialAccountNotice.count({ where: { accountId: ig.id } })).toBe(2);
    });

    it('[CON-06.2] marco que não vale mais, conta fora de ACTIVE ou renovação automática não avisam', async () => {
      const enqueue = spyNotices();
      const soon = await seedGrant('META_INSTAGRAM', { reauthAt: fromNow(12 * 3_600_000) });
      const igSoon = await seedAccount(soon, 'INSTAGRAM');
      const reauth = await seedAccount(soon, 'FACEBOOK', { status: 'NEEDS_REAUTH' });
      const auto = await seedGrant('META_FACEBOOK', { reauthAt: null });
      const page = await seedAccount(auto, 'FACEBOOK');

      await run('expiry-notice', { accountId: igSoon.id, kind: 'EXPIRY_7D' }); // já é o de 1 dia
      await run('expiry-notice', { accountId: reauth.id, kind: 'EXPIRY_1D' });
      await run('expiry-notice', { accountId: page.id, kind: 'EXPIRY_7D' });

      expect(enqueue).not.toHaveBeenCalled();
    });

    it('[CON-06.5] depois de voltar a ACTIVE (ciclo novo), os avisos valem de novo', async () => {
      const enqueue = spyNotices();
      const grant = await seedGrant('META_INSTAGRAM', { reauthAt: fromNow(5 * DAY) });
      const ig = await seedAccount(grant, 'INSTAGRAM');

      await run('expiry-notice', { accountId: ig.id, kind: 'EXPIRY_7D' });
      // Reconexão (Regra 3, passo 7) soma 1 em notice_cycle.
      await db.socialAccount.update({ where: { id: ig.id }, data: { noticeCycle: { increment: 1 } } });
      await run('expiry-notice', { accountId: ig.id, kind: 'EXPIRY_7D' });

      expect(enqueue).toHaveBeenCalledTimes(2);
      expect(enqueue.mock.calls.map(([, cycle]) => cycle)).toEqual([0, 1]);
    });
  });

  describe('[CON-01.8] pending-grant-cleanup', () => {
    it('[CON-01.8] grant pendente vencido é apagado com as fotos; o que ainda vale fica', async () => {
      const key = `locations/${ids.locationA1}/oauth/${randomUUID()}/0`;
      await worker.get(StorageAdapter).put(key, PNG, 'image/png');
      const sealed = sealCandidates(cipher, [
        {
          platform: 'FACEBOOK',
          type: 'FACEBOOK_PAGE',
          externalId: 'pagina-1',
          name: 'Página',
          username: null,
          pictureKey: key,
          accessToken: 'token-da-pagina',
          ineligibleReason: null,
        },
      ]);
      const expired = await seedGrant('META_FACEBOOK', {
        status: 'PENDING',
        pendingExpiresAt: fromNow(-60_000),
        pendingCandidatesEnc: sealed,
      });
      const fresh = await seedGrant('META_FACEBOOK', {
        status: 'PENDING',
        pendingExpiresAt: fromNow(10 * 60_000),
      });

      await run('pending-grant-cleanup', { grantId: expired.id });
      await run('pending-grant-cleanup', { grantId: fresh.id });
      await run('pending-grant-cleanup', { grantId: expired.id }); // repetido: nada a fazer

      expect(await db.socialGrant.count({ where: { id: expired.id } })).toBe(0);
      expect(await db.socialGrant.count({ where: { id: fresh.id } })).toBe(1);
      expect(await objectExists(key)).toBe(false);
    });
  });
});
