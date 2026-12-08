/** Início do fluxo e callback OAuth (spec 01, tarefa 6) com Postgres, Redis, RustFS e o adapter falso. */
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PROVIDER_SLUG, REQUIRED_SCOPES, type SocialAuthProvider } from '@crmsociais/shared';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import { runInTenant } from '../../src/common/tenant/tenant-context';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import type { FakeSocialProvider } from '../../src/integrations/social/fake.provider';
import { SocialProviderRegistry } from '../../src/integrations/social/provider-registry';
import { ProviderAuthError, ProviderTemporaryError } from '../../src/integrations/social/social-provider';
import { OAuthFlowService } from '../../src/modules/connections/oauth-flow.service';
import { openCandidates } from '../../src/modules/connections/pending-candidates';
import { seedTenants, superClient, type TenantFixture } from '../db';
import { createTestApi, TEST_APP_URL, TEST_JWT_SECRET } from '../test-api';

const META_APP_SECRET = 'segredo-do-app-meta-so-para-testes';
const TIKTOK_SECRET = 'segredo-do-app-tiktok-so-para-testes';
/** Google fica sem credenciais: é o provedor "não configurado". */
const PROVIDER_ENV = {
  META_APP_ID: '1234567890',
  META_APP_SECRET,
  META_FACEBOOK_CONFIG_ID: '1111',
  META_INSTAGRAM_CONFIG_ID: '2222',
  TIKTOK_CLIENT_KEY: 'tiktok-client-key',
  TIKTOK_CLIENT_SECRET: TIKTOK_SECRET,
};
const PNG = Buffer.from('89504e470d0a1a0a-foto-de-mentira', 'utf8');

let app: INestApplication;
let redis: Redis;
let db: PrismaClient;
let ids: TenantFixture;
let userId: string;
let pictures: Server;
let picturesUrl: string;

const fake = (provider: SocialAuthProvider) =>
  app.get(SocialProviderRegistry).get(provider) as FakeSocialProvider;

const tokenFor = (sub: string) =>
  new JwtService().sign(
    { sub, agencyId: ids.agencyA, agencyRole: 'MEMBER', scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );

const startCall = (provider: string, locationId = ids.locationA1) =>
  request(app.getHttpServer())
    .post(`/api/v1/locations/${locationId}/social-oauth/start`)
    .set('Authorization', `Bearer ${tokenFor(userId)}`)
    .send({ provider });

async function start(provider: SocialAuthProvider) {
  const res = await startCall(provider);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const url = new URL(res.body.authorizeUrl as string);
  return { url, state: url.searchParams.get('state')! };
}

const callbackCall = (slug: string, query: Record<string, string>) =>
  request(app.getHttpServer()).get(`/api/v1/oauth/${slug}/callback`).query(query);

/** Segue o retorno até o app: confere o 302 e devolve os parâmetros de `/conexao/retorno`. */
async function callback(slug: string, query: Record<string, string>) {
  const res = await callbackCall(slug, query);
  expect(res.status, JSON.stringify(res.body)).toBe(302);
  const location = new URL(res.headers.location as string);
  expect(`${location.origin}${location.pathname}`).toBe(`${TEST_APP_URL}/conexao/retorno`);
  return Object.fromEntries(location.searchParams);
}

const grants = () => db.socialGrant.findMany({ where: { locationId: ids.locationA1 } });
const exchanges = (provider: SocialAuthProvider) =>
  fake(provider).calls.filter((call) => call.method === 'exchangeCode');

beforeAll(async () => {
  db = superClient();
  redis = new Redis(inject('redisUrl'));
  app = await createTestApi(PROVIDER_ENV);
  await whenRedisReady(app.get(REDIS));
  pictures = createServer((req, res) => {
    if (req.url === '/foto.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' }).end(PNG);
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => pictures.listen(0, '127.0.0.1', resolve));
  picturesUrl = `http://127.0.0.1:${(pictures.address() as AddressInfo).port}`;
});

beforeEach(async () => {
  await redis.flushdb();
  ids = await seedTenants(db);
  userId = (await db.locationUser.findFirstOrThrow({ where: { locationId: ids.locationA1 } })).userId;
  await db.locationUser.updateMany({ where: { userId }, data: { role: 'MANAGER' } });
  for (const provider of ['META_FACEBOOK', 'META_INSTAGRAM', 'TIKTOK'] as const) fake(provider).reset();
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
  await db.$disconnect();
  await new Promise((resolve) => pictures.close(resolve));
});

describe('[CON-01.1] início do fluxo', () => {
  it('[CON-01.1][CON-11.1] devolve a URL de consentimento do adapter, com state e redirect_uri do callback', async () => {
    const { url, state } = await start('META_FACEBOOK');
    expect(url.origin).toBe('https://fake.social.invalid');
    expect(url.searchParams.get('redirect_uri')).toBe(`${TEST_APP_URL}/api/v1/oauth/meta-facebook/callback`);
    expect(state).toMatch(/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
    // Sem PKCE na Meta.
    expect(url.searchParams.has('code_challenge')).toBe(false);
  });

  it('[CON-11.1] o fluxo fica no Redis por no máximo 15 min, amarrado à sub-conta, à pessoa e à rede', async () => {
    const { state } = await start('META_INSTAGRAM');
    const key = `oauth:flow:${state.split('.')[0]}`;
    const ttl = await redis.pttl(key);
    expect(ttl).toBeGreaterThan(14 * 60_000);
    expect(ttl).toBeLessThanOrEqual(15 * 60_000);
    expect(JSON.parse((await redis.get(key))!)).toEqual({
      agencyId: ids.agencyA,
      locationId: ids.locationA1,
      actor: { kind: 'user', userId },
      provider: 'META_INSTAGRAM',
      mode: 'connect',
    });
  });

  it('[CON-11.1] PKCE: só o desafio vai à rede, e o verificador volta na troca do código', async () => {
    const { url, state } = await start('TIKTOK');
    const challenge = url.searchParams.get('code_challenge');
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await callback('tiktok', { code: 'codigo', state })).grant).toBeDefined();
    const [exchange] = exchanges('TIKTOK');
    const verifier = (exchange!.input as { codeVerifier: string }).codeVerifier;
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(challenge);
  });

  it('[CON-01.1] provedor sem credenciais → 503 PROVIDER_NOT_CONFIGURED, sem fluxo no Redis', async () => {
    const res = await startCall('GOOGLE');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('PROVIDER_NOT_CONFIGURED');
    expect(await redis.keys('oauth:flow:*')).toEqual([]);
  });

  it('[CON-01.1][CON-02.2] social-providers marca o que tem credenciais, sem devolvê-las', async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/locations/${ids.locationA1}/social-providers`)
      .set('Authorization', `Bearer ${tokenFor(userId)}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { provider: 'META_FACEBOOK', configured: true },
      { provider: 'META_INSTAGRAM', configured: true },
      { provider: 'TIKTOK', configured: true },
      { provider: 'GOOGLE', configured: false },
    ]);
    const body = JSON.stringify(res.body);
    for (const value of Object.values(PROVIDER_ENV)) expect(body).not.toContain(value);
  });

  it.each(['EDITOR', 'VIEWER'] as const)(
    '[CON-04.5] %s recebe 403 no início e em social-providers',
    async (role) => {
      await db.locationUser.updateMany({ where: { userId }, data: { role } });
      const providers = await request(app.getHttpServer())
        .get(`/api/v1/locations/${ids.locationA1}/social-providers`)
        .set('Authorization', `Bearer ${tokenFor(userId)}`);
      const started = await startCall('META_FACEBOOK');
      for (const res of [providers, started]) {
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
      }
      expect(await redis.keys('oauth:flow:*')).toEqual([]);
    },
  );
});

describe('[CON-01.2] callback', () => {
  it('[CON-01.2] grava o grant PENDING com os candidatos, sem criar conta, e manda à seleção', async () => {
    const { state } = await start('META_FACEBOOK');
    const before = Date.now();
    const back = await callback('meta-facebook', { code: 'codigo-da-meta', state });
    expect(Object.keys(back)).toEqual(['grant']);

    const [grant] = await grants();
    expect(grant).toMatchObject({
      id: back.grant,
      authProvider: 'META_FACEBOOK',
      externalUserId: 'fake-user-META_FACEBOOK',
      status: 'PENDING',
      createdByUserId: userId,
      inviteId: null,
      scopes: [...REQUIRED_SCOPES.META_FACEBOOK],
    });
    // CON-01.8: 30 min para a seleção.
    const expires = grant!.pendingExpiresAt!.getTime();
    expect(expires).toBeGreaterThanOrEqual(before + 30 * 60_000 - 1000);
    expect(expires).toBeLessThanOrEqual(Date.now() + 30 * 60_000);
    expect(await db.socialAccount.count({ where: { locationId: ids.locationA1 } })).toBe(0);
    expect(await db.socialAccountClaim.count({ where: { agencyId: ids.agencyA } })).toBe(0);

    // CON-02.3: Página e Instagram como itens separados; o token da Página vai junto, cifrado.
    const candidates = openCandidates(app.get(SecretCipher), grant!.pendingCandidatesEnc!);
    expect(candidates.map((c) => [c.platform, c.type, c.externalId])).toEqual([
      ['FACEBOOK', 'FACEBOOK_PAGE', 'fake-facebook'],
      ['INSTAGRAM', 'INSTAGRAM_BUSINESS', 'fake-instagram'],
    ]);
    expect(candidates[0]!.accessToken).toBe('fake-page-token');
  });

  it('[CON-11.5] tokens e candidatos ficam cifrados no banco', async () => {
    const { state } = await start('TIKTOK');
    await callback('tiktok', { code: 'codigo', state });
    const [grant] = await grants();
    const cipher = app.get(SecretCipher);
    const stored = JSON.stringify(grant);
    for (const plain of ['fake-access-token', 'fake-refresh-token', 'fake-tiktok', 'Conta TIKTOK']) {
      expect(stored).not.toContain(plain);
    }
    expect(cipher.decrypt(grant!.accessTokenEnc)).toBe('fake-access-token');
    expect(cipher.decrypt(grant!.refreshTokenEnc!)).toBe('fake-refresh-token');
  });

  it('[CON-01.2] fotos copiadas para o storage; foto que falha fica sem foto', async () => {
    const meta = fake('META_FACEBOOK');
    meta.candidates[0]!.pictureUrl = `${picturesUrl}/foto.png`;
    meta.candidates[1]!.pictureUrl = `${picturesUrl}/nao-existe.png`;
    const { state } = await start('META_FACEBOOK');
    const { grant: grantId } = await callback('meta-facebook', { code: 'codigo', state });

    const [grant] = await grants();
    const candidates = openCandidates(app.get(SecretCipher), grant!.pendingCandidatesEnc!);
    const key = `locations/${ids.locationA1}/oauth/${grantId}/0`;
    expect(candidates.map((c) => c.pictureKey)).toEqual([key, null]);
    const stored = await fetch(`${inject('mediaPublicUrl')}/${key}`);
    expect(stored.status).toBe(200);
    expect(stored.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await stored.arrayBuffer())).toEqual(PNG);
  });
});

describe('[CON-11.2] state recusado sem trocar o código', () => {
  it.each([
    ['ausente', () => ({ code: 'codigo' })],
    [
      'com a assinatura adulterada',
      (state: string) => ({
        code: 'codigo',
        state: `${state.slice(0, -2)}${state.endsWith('xx') ? 'yy' : 'xx'}`,
      }),
    ],
    ['de outro fluxo', () => ({ code: 'codigo', state: `${'A'.repeat(22)}.${'B'.repeat(43)}` })],
  ])('[CON-11.2] state %s → OAUTH_STATE_INVALID', async (_name, query) => {
    const { state } = await start('META_FACEBOOK');
    expect(await callback('meta-facebook', query(state))).toEqual({ erro: 'OAUTH_STATE_INVALID' });
    expect(exchanges('META_FACEBOOK')).toEqual([]);
    expect(await grants()).toEqual([]);
  });

  it('[CON-11.2] state vencido (o Redis já apagou o fluxo) → OAUTH_STATE_INVALID', async () => {
    const { state } = await start('META_FACEBOOK');
    await redis.pexpire(`oauth:flow:${state.split('.')[0]}`, 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await callback('meta-facebook', { code: 'codigo', state })).toEqual({
      erro: 'OAUTH_STATE_INVALID',
    });
    expect(exchanges('META_FACEBOOK')).toEqual([]);
  });

  it('[CON-11.2] state reusado → OAUTH_STATE_INVALID, e o código só é trocado uma vez', async () => {
    const { state } = await start('META_FACEBOOK');
    expect((await callback('meta-facebook', { code: 'codigo', state })).grant).toBeDefined();
    expect(await callback('meta-facebook', { code: 'codigo', state })).toEqual({
      erro: 'OAUTH_STATE_INVALID',
    });
    expect(exchanges('META_FACEBOOK')).toHaveLength(1);
    expect(await grants()).toHaveLength(1);
  });

  it('[CON-11.2] fluxo de uma rede no callback de outra → OAUTH_STATE_INVALID, e o fluxo é gasto', async () => {
    const { state } = await start('META_FACEBOOK');
    expect(await callback('tiktok', { code: 'codigo', state })).toEqual({ erro: 'OAUTH_STATE_INVALID' });
    expect(await callback('meta-facebook', { code: 'codigo', state })).toEqual({
      erro: 'OAUTH_STATE_INVALID',
    });
    expect(exchanges('TIKTOK')).toEqual([]);
    expect(exchanges('META_FACEBOOK')).toEqual([]);
  });

  it('[CON-11.2] rede desconhecida ou parâmetro fora da lista → OAUTH_STATE_INVALID', async () => {
    const { state } = await start('META_FACEBOOK');
    expect(await callback('linkedin', { code: 'codigo', state })).toEqual({ erro: 'OAUTH_STATE_INVALID' });
    expect(await callback('meta-facebook', { code: 'codigo', state, extra: '1' })).toEqual({
      erro: 'OAUTH_STATE_INVALID',
    });
    expect(exchanges('META_FACEBOOK')).toEqual([]);
  });
});

describe('[CON-01.5] consentimento negado', () => {
  it.each([
    ['error=access_denied', { error: 'access_denied', error_reason: 'user_denied' }],
    ['sem code', {}],
  ])('[CON-01.5] %s → OAUTH_DENIED, sem troca nem grant', async (_name, extra) => {
    const { state } = await start('META_INSTAGRAM');
    expect(await callback('meta-instagram', { state, ...extra })).toEqual({ erro: 'OAUTH_DENIED' });
    expect(exchanges('META_INSTAGRAM')).toEqual([]);
    expect(await grants()).toEqual([]);
  });
});

describe('[CON-01.6] escopos pela metade', () => {
  it('[CON-01.6] OAUTH_SCOPES_MISSING com a rede e o que falta; nada gravado', async () => {
    fake('META_FACEBOOK').grant.scopes = REQUIRED_SCOPES.META_FACEBOOK.filter(
      (scope) => !['pages_manage_posts', 'instagram_manage_insights'].includes(scope),
    );
    const { state } = await start('META_FACEBOOK');
    expect(await callback('meta-facebook', { code: 'codigo', state })).toEqual({
      erro: 'OAUTH_SCOPES_MISSING',
      rede: 'META_FACEBOOK',
      faltam: 'pages_manage_posts,instagram_manage_insights',
    });
    expect(await grants()).toEqual([]);
    expect(fake('META_FACEBOOK').calls.map((c) => c.method)).toEqual(['exchangeCode']);
  });
});

describe('[CON-01.7] nenhuma conta elegível', () => {
  it('[CON-01.7] lista vazia → NO_ELIGIBLE_ACCOUNTS com a rede, sem grant', async () => {
    fake('META_INSTAGRAM').candidates = [];
    const { state } = await start('META_INSTAGRAM');
    expect(await callback('meta-instagram', { code: 'codigo', state })).toEqual({
      erro: 'NO_ELIGIBLE_ACCOUNTS',
      rede: 'META_INSTAGRAM',
    });
    expect(await grants()).toEqual([]);
  });

  it('[CON-01.7] só contas não suportadas → NO_ELIGIBLE_ACCOUNTS', async () => {
    for (const candidate of fake('META_FACEBOOK').candidates) {
      candidate.ineligibleReason = 'Você precisa poder publicar nesta Página';
    }
    const { state } = await start('META_FACEBOOK');
    expect((await callback('meta-facebook', { code: 'codigo', state })).erro).toBe('NO_ELIGIBLE_ACCOUNTS');
    expect(await grants()).toEqual([]);
  });

  it('[CON-01.4] com ao menos uma elegível, as outras seguem para a seleção com o motivo', async () => {
    fake('META_FACEBOOK').candidates[0]!.ineligibleReason = 'Você precisa poder publicar nesta Página';
    const { state } = await start('META_FACEBOOK');
    expect((await callback('meta-facebook', { code: 'codigo', state })).grant).toBeDefined();
    const [grant] = await grants();
    const candidates = openCandidates(app.get(SecretCipher), grant!.pendingCandidatesEnc!);
    expect(candidates.map((c) => c.ineligibleReason)).toEqual([
      'Você precisa poder publicar nesta Página',
      null,
    ]);
  });
});

describe('[CON-01.9] plataforma fora', () => {
  it.each([
    ['timeout na troca do código', 'exchangeCode', new ProviderTemporaryError('TIMEOUT')],
    ['5xx ao listar as contas', 'listCandidates', new ProviderTemporaryError('SERVER_ERROR')],
    ['rate limit ao listar as contas', 'listCandidates', new ProviderTemporaryError('RATE_LIMITED')],
    ['código recusado pela rede', 'exchangeCode', new ProviderAuthError('AUTH_ERROR')],
  ] as const)('[CON-01.9] %s → PLATFORM_UNAVAILABLE, sem grant nem fotos', async (_name, method, error) => {
    const meta = fake('META_FACEBOOK');
    meta.candidates[0]!.pictureUrl = `${picturesUrl}/foto.png`;
    meta.failNext(method, error);
    const { state } = await start('META_FACEBOOK');
    expect(await callback('meta-facebook', { code: 'codigo', state })).toEqual({
      erro: 'PLATFORM_UNAVAILABLE',
    });
    expect(await grants()).toEqual([]);
  });

  it('[CON-01.9] falha ao gravar depois das fotos: sem grant e sem foto sobrando', async () => {
    const meta = fake('META_FACEBOOK');
    meta.candidates[0]!.pictureUrl = `${picturesUrl}/foto.png`;
    // A sub-conta some entre o início e o retorno: o INSERT do grant falha na FK.
    const orphan = randomUUID();
    await db.location.create({ data: { id: orphan, agencyId: ids.agencyA, name: `Some ${orphan}` } });
    const service = app.get(OAuthFlowService);
    const { authorizeUrl } = await runInTenant({ agencyId: ids.agencyA, locationId: orphan, userId }, () =>
      service.start(orphan, userId, 'META_FACEBOOK'),
    );
    const state = new URL(authorizeUrl).searchParams.get('state')!;
    await db.location.delete({ where: { id: orphan } });

    const back = await callback('meta-facebook', { code: 'codigo', state });
    expect(back).toEqual({ erro: 'INTERNAL_ERROR' });
    expect(await db.socialGrant.count({ where: { locationId: orphan } })).toBe(0);
    // A foto foi baixada e copiada antes do INSERT; depois da falha, nada fica no storage.
    expect(meta.calls.map((c) => c.method)).toEqual(['exchangeCode', 'listCandidates']);
    expect(await listKeys(`locations/${orphan}/`)).toEqual([]);
  });
});

describe('[CON-NF4] desempenho do callback', () => {
  it('[CON-NF4] p95 ≤ 3 s em 200 execuções com o adapter falso sem latência', async () => {
    const service = app.get(OAuthFlowService);
    const tenant = { agencyId: ids.agencyA, locationId: ids.locationA1, userId };
    const durations: number[] = [];
    for (let i = 0; i < 200; i++) {
      const { authorizeUrl } = await runInTenant(tenant, () =>
        service.start(ids.locationA1, userId, 'META_FACEBOOK'),
      );
      const state = new URL(authorizeUrl).searchParams.get('state')!;
      const startedAt = performance.now();
      const url = await service.callback(PROVIDER_SLUG.META_FACEBOOK, { code: `codigo-${i}`, state });
      durations.push(performance.now() - startedAt);
      expect(new URL(url).searchParams.has('grant')).toBe(true);
    }
    durations.sort((a, b) => a - b);
    expect(durations[Math.ceil(0.95 * durations.length) - 1]).toBeLessThanOrEqual(3000);
  }, 120_000);
});

/** Chaves no bucket de mídia com o prefixo (API S3 do RustFS). */
async function listKeys(prefix: string): Promise<string[]> {
  const { ListObjectsV2Command, S3Client } = await import('@aws-sdk/client-s3');
  const client = new S3Client({
    endpoint: inject('s3Endpoint'),
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: 'crm-test-access', secretAccessKey: 'crm-test-s3-secret' },
  });
  const out = await client.send(new ListObjectsV2Command({ Bucket: 'crm-media', Prefix: prefix }));
  client.destroy();
  return (out.Contents ?? []).map((object) => object.Key!);
}
