/** Token para uso, renovação, NEEDS_REAUTH e aviso (spec 01, tarefa 10), no processo worker. */
import { randomUUID } from 'node:crypto';
import type { SocialAuthProvider, SocialPlatform } from '@crmsociais/shared';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplicationContext } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import type Redis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorker } from '../../src/app/bootstrap';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { MailAdapter, type MailMessage } from '../../src/integrations/mail/mail.adapter';
import type { FakeSocialProvider } from '../../src/integrations/social/fake.provider';
import { SocialProviderRegistry } from '../../src/integrations/social/provider-registry';
import {
  ProviderAuthError,
  type ProviderGrant,
  ProviderTemporaryError,
} from '../../src/integrations/social/social-provider';
import { ConnectionNoticeMailer } from '../../src/modules/connections/connection-notice.mailer';
import {
  AccountNotUsableError,
  GrantTokensService,
} from '../../src/modules/connections/grant-tokens.service';
import { ConnectionHealthService } from '../../src/modules/connections/health.service';
import {
  SOCIAL_AUTH_QUEUE,
  SocialAuthQueue,
  type TokenRefreshJob,
} from '../../src/modules/connections/social-auth-queue';
import { SocialAuthProcessor } from '../../src/modules/connections/social-auth.processor';
import { MailQueue } from '../../src/modules/users/mail-queue';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { TEST_APP_URL, TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';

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

let worker: INestApplicationContext;
let db: PrismaClient;
let redis: Redis;
let ids: TenantFixture;
let creator: string; // quem iniciou os grants (CHECK de um autor)
const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });

const fake = (provider: SocialAuthProvider) =>
  worker.get(SocialProviderRegistry).get(provider) as FakeSocialProvider;
const tokens = () => worker.get(GrantTokensService);
const health = () => worker.get(ConnectionHealthService);
const inA1 = <T>(fn: () => Promise<T>) =>
  runInTenant({ agencyId: ids.agencyA, locationId: ids.locationA1 }, fn);
const minutesFromNow = (m: number) => new Date(Date.now() + m * 60_000);

async function seedGrant(
  provider: SocialAuthProvider,
  opts: { accessExpiresAt?: Date | null; reauthAt?: Date | null; locationId?: string } = {},
) {
  return db.socialGrant.create({
    data: {
      locationId: opts.locationId ?? ids.locationA1,
      authProvider: provider,
      externalUserId: `pessoa-${randomUUID()}`,
      status: 'ACTIVE',
      accessTokenEnc: cipher.encrypt('token-do-grant'),
      refreshTokenEnc: cipher.encrypt('refresh-antigo'),
      accessExpiresAt: opts.accessExpiresAt ?? null,
      reauthAt: opts.reauthAt ?? null,
      scopes: ['escopo'],
      createdByUserId: creator,
    },
  });
}

async function seedAccount(
  grant: { id: string; authProvider: SocialAuthProvider; locationId: string },
  platform: SocialPlatform,
  opts: { status?: 'ACTIVE' | 'NEEDS_REAUTH' | 'DISCONNECTED'; pageToken?: string } = {},
) {
  const status = opts.status ?? 'ACTIVE';
  return db.socialAccount.create({
    data: {
      locationId: grant.locationId,
      grantId: status === 'DISCONNECTED' ? null : grant.id,
      platform,
      authProvider: grant.authProvider,
      type: TYPE[platform],
      externalId: `ext-${randomUUID()}`,
      name: `Conta ${platform}`,
      accessTokenEnc: opts.pageToken ? cipher.encrypt(opts.pageToken) : null,
      status,
      statusChangedAt: new Date(),
      connectedAt: new Date(),
    },
  });
}

const grantPlain = (overrides: Partial<ProviderGrant> = {}): ProviderGrant => ({
  externalUserId: 'pessoa',
  accessToken: 'token-novo',
  refreshToken: 'refresh-novo',
  accessExpiresAt: minutesFromNow(24 * 60),
  refreshExpiresAt: minutesFromNow(365 * 24 * 60),
  reauthAt: minutesFromNow(365 * 24 * 60),
  scopes: ['escopo'],
  ...overrides,
});

const runRefreshJob = (grantId: string) =>
  worker.get(SocialAuthProcessor).process({
    id: randomUUID(),
    name: 'token-refresh',
    data: { agencyId: ids.agencyA, locationId: ids.locationA1, grantId },
  } as Job<TokenRefreshJob>);

const spyNotices = () => vi.spyOn(worker.get(MailQueue), 'enqueueConnectionNotice').mockResolvedValue();

beforeAll(async () => {
  db = superClient();
  Object.assign(process.env, testEnv(PROVIDER_ENV));
  worker = await createWorker();
  redis = worker.get(REDIS);
  await whenRedisReady(redis);
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await redis.flushdb();
  ids = await seedTenants(db);
  creator = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  for (const provider of ['META_FACEBOOK', 'TIKTOK', 'GOOGLE'] as const) fake(provider).reset();
});

afterAll(async () => {
  await worker.close();
  await db.$disconnect();
});

describe('[CON-05.4] token para uso', () => {
  it('[CON-05.4] conta NEEDS_REAUTH, DISCONNECTED ou de outra sub-conta → AccountNotUsableError', async () => {
    const grant = await seedGrant('META_FACEBOOK');
    const reauth = await seedAccount(grant, 'FACEBOOK', { status: 'NEEDS_REAUTH' });
    const off = await seedAccount(grant, 'INSTAGRAM', { status: 'DISCONNECTED' });
    const otherGrant = await seedGrant('META_FACEBOOK', { locationId: ids.locationA2 });
    const elsewhere = await seedAccount(otherGrant, 'FACEBOOK');
    for (const [id, status] of [
      [reauth.id, 'NEEDS_REAUTH'],
      [off.id, 'DISCONNECTED'],
      [elsewhere.id, 'NOT_FOUND'],
    ] as const) {
      const error = await inA1(() => tokens().getCredentials(id)).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AccountNotUsableError);
      expect(error).toMatchObject({ status });
    }
  });

  it('[CON-05.4] conta ACTIVE: token da Página quando existe, senão o do grant', async () => {
    const meta = await seedGrant('META_FACEBOOK');
    const page = await seedAccount(meta, 'FACEBOOK', { pageToken: 'token-da-pagina' });
    const tiktokGrant = await seedGrant('TIKTOK', { accessExpiresAt: minutesFromNow(600) });
    const tiktok = await seedAccount(tiktokGrant, 'TIKTOK');
    expect(await inA1(() => tokens().getCredentials(page.id))).toEqual({
      accountId: page.id,
      platform: 'FACEBOOK',
      provider: 'META_FACEBOOK',
      externalId: page.externalId,
      accessToken: 'token-da-pagina',
    });
    expect((await inA1(() => tokens().getCredentials(tiktok.id))).accessToken).toBe('token-do-grant');
    expect(fake('TIKTOK').calls.filter((c) => c.method === 'refresh')).toHaveLength(0);
  });
});

describe('[CON-05.1] renovação', () => {
  it('[CON-05.1] TikTok na janela renova e grava todos os valores novos cifrados', async () => {
    const grant = await seedGrant('TIKTOK', { accessExpiresAt: minutesFromNow(30) });
    const account = await seedAccount(grant, 'TIKTOK');
    const fresh = grantPlain();
    fake('TIKTOK').grant = fresh;

    const credentials = await inA1(() => tokens().getCredentials(account.id));
    expect(credentials.accessToken).toBe('token-novo');
    const refreshes = fake('TIKTOK').calls.filter((c) => c.method === 'refresh');
    expect(refreshes).toHaveLength(1);
    expect(refreshes[0]!.input).toMatchObject({
      accessToken: 'token-do-grant',
      refreshToken: 'refresh-antigo',
    });

    const after = await db.socialGrant.findUniqueOrThrow({ where: { id: grant.id } });
    expect(cipher.decrypt(after.accessTokenEnc)).toBe('token-novo');
    expect(cipher.decrypt(after.refreshTokenEnc!)).toBe('refresh-novo');
    expect(after.accessTokenEnc).not.toContain('token-novo');
    expect(after).toMatchObject({
      accessExpiresAt: fresh.accessExpiresAt,
      refreshExpiresAt: fresh.refreshExpiresAt,
      reauthAt: fresh.reauthAt,
    });
  });

  it('[CON-05.1] fora da janela não renova; Google só com 5 min ou menos; Meta nunca', async () => {
    const tiktok = await seedAccount(
      await seedGrant('TIKTOK', { accessExpiresAt: minutesFromNow(90) }),
      'TIKTOK',
    );
    const youtubeLater = await seedAccount(
      await seedGrant('GOOGLE', { accessExpiresAt: minutesFromNow(10) }),
      'YOUTUBE',
    );
    const meta = await seedAccount(
      await seedGrant('META_FACEBOOK', { accessExpiresAt: minutesFromNow(1) }),
      'FACEBOOK',
    );
    for (const account of [tiktok, youtubeLater, meta]) {
      expect((await inA1(() => tokens().getCredentials(account.id))).accessToken).toBe('token-do-grant');
    }
    expect(fake('TIKTOK').calls).toHaveLength(0);
    expect(fake('GOOGLE').calls).toHaveLength(0);

    const youtubeNow = await seedAccount(
      await seedGrant('GOOGLE', { accessExpiresAt: minutesFromNow(4) }),
      'YOUTUBE',
    );
    fake('GOOGLE').grant = grantPlain({ refreshToken: null });
    expect((await inA1(() => tokens().getCredentials(youtubeNow.id))).accessToken).toBe('token-novo');
    // O Google não devolve refresh novo: o antigo continua.
    const after = await db.socialGrant.findUniqueOrThrow({ where: { id: youtubeNow.grantId! } });
    expect(cipher.decrypt(after.refreshTokenEnc!)).toBe('refresh-antigo');
  });

  it('[CON-05.1] duas renovações concorrentes chamam a rede uma vez e não perdem o refresh novo', async () => {
    const grant = await seedGrant('TIKTOK', { accessExpiresAt: minutesFromNow(5) });
    const account = await seedAccount(grant, 'TIKTOK');
    let calls = 0;
    vi.spyOn(fake('TIKTOK'), 'refresh').mockImplementation(async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 300));
      return grantPlain({ refreshToken: `refresh-${calls}` });
    });
    const [a, b] = await Promise.all([
      inA1(() => tokens().getCredentials(account.id)),
      inA1(() => tokens().getCredentials(account.id)),
    ]);
    expect(calls).toBe(1);
    expect(a.accessToken).toBe('token-novo');
    expect(b.accessToken).toBe('token-novo');
    const after = await db.socialGrant.findUniqueOrThrow({ where: { id: grant.id } });
    expect(cipher.decrypt(after.refreshTokenEnc!)).toBe('refresh-1');
    expect(await redis.exists(`social:grant-refresh:${grant.id}`)).toBe(0);
  });

  it('[CON-05.1][CON-11.5] o job token-refresh leva só ids, com 8 tentativas e espera crescente', async () => {
    const queue = worker.get<Queue>(getQueueToken(SOCIAL_AUTH_QUEUE));
    const add = vi.spyOn(queue, 'add').mockResolvedValue({} as never);
    const grant = await seedGrant('TIKTOK', { accessExpiresAt: minutesFromNow(30) });
    // Quem enfileira é o varredor do scheduler (tarefa 11): aqui, a mesma classe sobre a fila.
    await new SocialAuthQueue(queue).enqueueTokenRefresh(
      { agencyId: ids.agencyA, locationId: ids.locationA1, grantId: grant.id },
      `token-refresh-${grant.id}-1`,
    );
    expect(add).toHaveBeenCalledExactlyOnceWith(
      'token-refresh',
      { agencyId: ids.agencyA, locationId: ids.locationA1, grantId: grant.id },
      expect.objectContaining({
        jobId: `token-refresh-${grant.id}-1`,
        attempts: 8,
        backoff: { type: 'exponential', delay: 60_000 },
      }),
    );
  });
});

describe('[CON-05.2] erro temporário', () => {
  it('[CON-05.2] o job falha para tentar de novo, sem mudar status nem tokens', async () => {
    const grant = await seedGrant('TIKTOK', { accessExpiresAt: minutesFromNow(30) });
    const account = await seedAccount(grant, 'TIKTOK');
    fake('TIKTOK').failNext('refresh', new ProviderTemporaryError('SERVER_ERROR'));
    await expect(runRefreshJob(grant.id)).rejects.toBeInstanceOf(ProviderTemporaryError);

    expect(await db.socialAccount.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject({
      status: 'ACTIVE',
      statusReason: null,
    });
    expect(await db.socialGrant.findUniqueOrThrow({ where: { id: grant.id } })).toEqual(grant);
    expect(await redis.exists(`social:grant-refresh:${grant.id}`)).toBe(0);
    expect(await db.auditLog.count({ where: { entityId: account.id } })).toBe(0);

    // Próxima tentativa com a rede de volta: renova.
    fake('TIKTOK').grant = grantPlain();
    await runRefreshJob(grant.id);
    const after = await db.socialGrant.findUniqueOrThrow({ where: { id: grant.id } });
    expect(cipher.decrypt(after.accessTokenEnc)).toBe('token-novo');
  });

  it('[CON-05.2] no uso, com o acesso atual ainda válido, segue com ele', async () => {
    const account = await seedAccount(
      await seedGrant('TIKTOK', { accessExpiresAt: minutesFromNow(30) }),
      'TIKTOK',
    );
    fake('TIKTOK').failNext('refresh', new ProviderTemporaryError('TIMEOUT'));
    expect((await inA1(() => tokens().getCredentials(account.id))).accessToken).toBe('token-do-grant');

    const expired = await seedAccount(
      await seedGrant('TIKTOK', { accessExpiresAt: minutesFromNow(-1) }),
      'TIKTOK',
    );
    fake('TIKTOK').failNext('refresh', new ProviderTemporaryError('TIMEOUT'));
    await expect(inA1(() => tokens().getCredentials(expired.id))).rejects.toBeInstanceOf(
      ProviderTemporaryError,
    );
    expect((await db.socialAccount.findUniqueOrThrow({ where: { id: expired.id } })).status).toBe('ACTIVE');
  });
});

describe('[CON-05.3] erro de autorização → NEEDS_REAUTH', () => {
  it('[CON-05.3][CON-06.3][CON-13.1] marca todas as contas do grant uma vez, audita como sistema e avisa', async () => {
    const enqueue = spyNotices();
    const grant = await seedGrant('META_FACEBOOK');
    const page = await seedAccount(grant, 'FACEBOOK', { pageToken: 'token-da-pagina' });
    const instagram = await seedAccount(grant, 'INSTAGRAM');
    const alreadyOff = await seedAccount(grant, 'INSTAGRAM', { status: 'DISCONNECTED' });
    // A Meta não renova: a recusa chega pelo uso (spec 02/04) ou pela saúde (tarefa 11).
    const changed = await inA1(() => health().markGrantNeedsReauth(grant.id, 'PASSWORD_CHANGED'));
    expect(changed.sort()).toEqual([page.id, instagram.id].sort());
    for (const id of [page.id, instagram.id]) {
      expect(await db.socialAccount.findUniqueOrThrow({ where: { id } })).toMatchObject({
        status: 'NEEDS_REAUTH',
        statusReason: 'PASSWORD_CHANGED',
      });
      const audits = await db.auditLog.findMany({
        where: { entityId: id, action: 'social_account.needs_reauth' },
      });
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ userId: null, agencyId: ids.agencyA, locationId: ids.locationA1 });
      expect(audits[0]!.data).toMatchObject({ actor: 'system', reason: 'PASSWORD_CHANGED' });
      expect(JSON.stringify(audits[0]!.data)).not.toMatch(/token/i);
      expect(await db.socialAccountNotice.count({ where: { accountId: id, kind: 'NEEDS_REAUTH' } })).toBe(1);
    }
    expect((await db.socialAccount.findUniqueOrThrow({ where: { id: alreadyOff.id } })).status).toBe(
      'DISCONNECTED',
    );
    expect(enqueue).toHaveBeenCalledTimes(2);
    for (const [payload, cycle] of enqueue.mock.calls) {
      expect(Object.keys(payload).sort()).toEqual(['accountId', 'agencyId', 'kind', 'locationId']);
      expect(payload).toMatchObject({ kind: 'NEEDS_REAUTH', locationId: ids.locationA1 });
      expect(cycle).toBe(0);
    }

    // Repetir (job reprocessado, outro worker) não muda, não audita nem avisa de novo.
    expect(await inA1(() => health().markGrantNeedsReauth(grant.id, 'TOKEN_REVOKED'))).toEqual([]);
    expect(
      await db.auditLog.count({ where: { agencyId: ids.agencyA, action: 'social_account.needs_reauth' } }),
    ).toBe(2);
    expect(enqueue).toHaveBeenCalledTimes(2);
    await expect(inA1(() => tokens().getCredentials(page.id))).rejects.toBeInstanceOf(AccountNotUsableError);
  });

  it('[CON-05.3] refresh recusado pela rede: o job marca as contas e termina sem nova tentativa', async () => {
    const enqueue = spyNotices();
    const grant = await seedGrant('TIKTOK', { accessExpiresAt: minutesFromNow(30) });
    const account = await seedAccount(grant, 'TIKTOK');
    fake('TIKTOK').failNext('refresh', new ProviderAuthError('TOKEN_EXPIRED'));
    await expect(runRefreshJob(grant.id)).resolves.toBeUndefined();
    expect(await db.socialAccount.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject({
      status: 'NEEDS_REAUTH',
      statusReason: 'TOKEN_EXPIRED',
    });
    expect(enqueue).toHaveBeenCalledOnce();
    expect(await redis.exists(`social:grant-refresh:${grant.id}`)).toBe(0);
  });

  it('[CON-06.4] dois workers ao mesmo tempo: uma transição, uma auditoria, um aviso por conta', async () => {
    const enqueue = spyNotices();
    const grant = await seedGrant('META_FACEBOOK');
    const page = await seedAccount(grant, 'FACEBOOK');
    const results = await Promise.all([
      inA1(() => health().markNeedsReauth([page.id], 'TOKEN_REVOKED')),
      inA1(() => health().markNeedsReauth([page.id], 'TOKEN_REVOKED')),
    ]);
    expect(results.flat()).toEqual([page.id]);
    expect(
      await db.auditLog.count({ where: { entityId: page.id, action: 'social_account.needs_reauth' } }),
    ).toBe(1);
    expect(await db.socialAccountNotice.count({ where: { accountId: page.id } })).toBe(1);
    expect(enqueue).toHaveBeenCalledOnce();

    // Reinício: o marco gravado segura o aviso; um ciclo novo (voltou a ACTIVE) libera.
    expect(await inA1(() => health().notify(page.id, 'NEEDS_REAUTH'))).toBe(false);
    await db.socialAccount.update({ where: { id: page.id }, data: { noticeCycle: { increment: 1 } } });
    expect(await inA1(() => health().notify(page.id, 'NEEDS_REAUTH'))).toBe(true);
    expect(enqueue).toHaveBeenLastCalledWith(expect.objectContaining({ accountId: page.id }), 1);
  });

  it('[CON-06.4] falha ao enfileirar desfaz o marco, e a próxima tentativa avisa', async () => {
    const grant = await seedGrant('META_FACEBOOK');
    const page = await seedAccount(grant, 'FACEBOOK');
    const enqueue = vi
      .spyOn(worker.get(MailQueue), 'enqueueConnectionNotice')
      .mockRejectedValueOnce(new Error('Redis fora'))
      .mockResolvedValue();
    await expect(inA1(() => health().markNeedsReauth([page.id], 'TOKEN_REVOKED'))).rejects.toThrow(
      'Redis fora',
    );
    expect((await db.socialAccount.findUniqueOrThrow({ where: { id: page.id } })).status).toBe(
      'NEEDS_REAUTH',
    );
    expect(await db.socialAccountNotice.count({ where: { accountId: page.id } })).toBe(0);

    await inA1(() => health().markNeedsReauth([page.id], 'TOKEN_REVOKED'));
    expect(await db.socialAccountNotice.count({ where: { accountId: page.id } })).toBe(1);
    expect(enqueue).toHaveBeenCalledTimes(2);
  });
});

describe('[CON-06.3] e-mail de reconexão', () => {
  async function seedUsers() {
    const make = (name: string, agencyRole: 'OWNER' | 'ADMIN' | 'MEMBER', extra: object = {}) =>
      db.user.create({
        data: {
          agencyId: ids.agencyA,
          name,
          email: `${name.toLowerCase().replace(/\s/g, '-')}-${randomUUID().slice(0, 8)}@teste.local`,
          agencyRole,
          passwordHash: 'hash',
          ...extra,
        },
      });
    const users = {
      manager: await make('Gerente A1', 'MEMBER'),
      editor: await make('Editor A1', 'MEMBER'),
      managerA2: await make('Gerente A2', 'MEMBER'),
      inactiveManager: await make('Gerente Inativo', 'MEMBER', { active: false }),
      owner: await make('Dona', 'OWNER'),
      admin: await make('Coordenação', 'ADMIN'),
      adminNoPassword: await make('Admin Convidado', 'ADMIN', { passwordHash: null }),
      inactiveAdmin: await make('Admin Inativo', 'ADMIN', { active: false }),
    };
    await db.locationUser.createMany({
      data: [
        { locationId: ids.locationA1, userId: users.manager.id, agencyId: ids.agencyA, role: 'MANAGER' },
        { locationId: ids.locationA1, userId: users.editor.id, agencyId: ids.agencyA, role: 'EDITOR' },
        { locationId: ids.locationA2, userId: users.managerA2.id, agencyId: ids.agencyA, role: 'MANAGER' },
        {
          locationId: ids.locationA1,
          userId: users.inactiveManager.id,
          agencyId: ids.agencyA,
          role: 'MANAGER',
        },
      ],
    });
    return users;
  }

  const sendNotice = (accountId: string, kind: 'NEEDS_REAUTH' | 'EXPIRY_7D' = 'NEEDS_REAUTH') =>
    inA1(() =>
      worker
        .get(ConnectionNoticeMailer)
        .send({ agencyId: ids.agencyA, locationId: ids.locationA1, accountId, kind }),
    );

  it('[CON-06.3] vai aos MANAGERs da sub-conta e aos OWNER/ADMIN ativos, com motivo e link', async () => {
    const users = await seedUsers();
    const sent: MailMessage[] = [];
    vi.spyOn(worker.get(MailAdapter), 'send').mockImplementation(async (m) => {
      sent.push(m);
    });
    const grant = await seedGrant('META_FACEBOOK');
    const page = await seedAccount(grant, 'FACEBOOK', { pageToken: 'token-da-pagina' });
    await db.socialAccount.update({
      where: { id: page.id },
      data: { status: 'NEEDS_REAUTH', statusReason: 'PASSWORD_CHANGED', name: 'Clínica <Sorriso>' },
    });

    await sendNotice(page.id);
    expect(sent.map((m) => m.to).sort()).toEqual(
      [users.manager.email, users.owner.email, users.admin.email].sort(),
    );
    const link = `${TEST_APP_URL}/l/${ids.locationA1}/contas`;
    for (const message of sent) {
      expect(message.subject).toBe('Reconecte a conta Clínica <Sorriso> (Facebook)');
      expect(message.text).toContain('A senha da conta foi trocada');
      expect(message.text).toContain('Clínica A1');
      expect(message.text).toContain(link);
      expect(message.html).toContain('Clínica &lt;Sorriso&gt;');
      expect(`${message.text}${message.html}`).not.toMatch(/token-da-pagina|token-do-grant/);
    }
  });

  it('[CON-06.3] conta que voltou a ACTIVE antes do envio não gera e-mail', async () => {
    await seedUsers();
    const send = vi.spyOn(worker.get(MailAdapter), 'send').mockResolvedValue();
    const page = await seedAccount(await seedGrant('META_FACEBOOK'), 'FACEBOOK');
    await sendNotice(page.id);
    expect(send).not.toHaveBeenCalled();
  });

  it('[CON-06.2] o aviso de vencimento traz os dias restantes', async () => {
    const users = await seedUsers();
    const sent: MailMessage[] = [];
    vi.spyOn(worker.get(MailAdapter), 'send').mockImplementation(async (m) => {
      sent.push(m);
    });
    const page = await seedAccount(
      await seedGrant('META_INSTAGRAM', { reauthAt: minutesFromNow(6 * 24 * 60 + 60) }),
      'INSTAGRAM',
    );
    await sendNotice(page.id, 'EXPIRY_7D');
    expect(sent).toHaveLength(3);
    expect(sent.find((m) => m.to === users.manager.email)!.subject).toBe(
      'O acesso à conta Conta INSTAGRAM (Instagram) vence em 7 dia(s)',
    );
  });
});
