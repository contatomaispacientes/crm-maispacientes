/** Contrato do Login do Facebook contra respostas em `test/fixtures/social/meta-facebook/`. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REQUIRED_SCOPES } from '@crmsociais/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appSecretProof } from './http';
import { MetaFacebookProvider } from './meta-facebook.provider';
import { ProviderAuthError, ProviderTemporaryError, type ProviderGrant } from './social-provider';

const APP_ID = '111111111111111';
const SECRET = 'segredo-do-app';
const REDIRECT = 'https://app.exemplo.test/api/v1/oauth/meta-facebook/callback';

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(join(__dirname, '../../../test/fixtures/social/meta-facebook', `${name}.json`), 'utf8'),
  );
const errors = fixture('errors');

const CONFIG_ID = '222222222222222';
const provider = new MetaFacebookProvider({ appId: APP_ID, appSecret: SECRET, configId: CONFIG_ID });

type Reply = { status?: number; body: unknown };

/** Responde as chamadas na ordem e guarda as URLs pedidas. */
const graph = (...replies: Reply[]) => {
  const urls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      urls.push(new URL(input));
      const reply = replies[urls.length - 1];
      if (!reply) throw new Error('chamada a mais');
      return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
    }),
  );
  return urls;
};

const ok = (name: string): Reply => ({ body: fixture(name) });
const fail = (name: string, status = 400): Reply => ({ status, body: errors[name] });

const grant: ProviderGrant = {
  externalUserId: '900000000000001',
  accessToken: 'token-longo-de-usuario',
  refreshToken: null,
  accessExpiresAt: null,
  refreshExpiresAt: null,
  reauthAt: null,
  scopes: [...REQUIRED_SCOPES.META_FACEBOOK],
};

const checkPage = {
  grant,
  platform: 'FACEBOOK' as const,
  externalId: '100000000000001',
  accountToken: 'token-da-pagina-1',
};

const exchange = () => provider.exchangeCode({ code: 'codigo', redirectUri: REDIRECT });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('[CON-01.1] consentimento do Facebook', () => {
  it('[CON-01.1] leva à tela oficial com a configuração que pede os escopos, sem `scope`', () => {
    const url = new URL(provider.authorizeUrl({ state: 's.1', redirectUri: REDIRECT }));
    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v27.0/dialog/oauth');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: APP_ID,
      redirect_uri: REDIRECT,
      state: 's.1',
      response_type: 'code',
      config_id: CONFIG_ID,
    });
    expect(url.toString()).not.toContain(SECRET);
  });

  it('[CON-01.1] usa a versão da Graph API configurada', () => {
    const custom = new MetaFacebookProvider({
      appId: APP_ID,
      appSecret: SECRET,
      configId: CONFIG_ID,
      graphVersion: 'v28.0',
    });
    expect(new URL(custom.authorizeUrl({ state: 's', redirectUri: REDIRECT })).pathname).toBe(
      '/v28.0/dialog/oauth',
    );
  });
});

describe('[CON-01.1] troca do código', () => {
  it('[CON-05.1] troca por token longo, lê os escopos concedidos e a data de novo login', async () => {
    const urls = graph(ok('token-short'), ok('token-long'), ok('debug-token-user'));

    await expect(exchange()).resolves.toEqual({
      externalUserId: '900000000000001',
      accessToken: 'token-longo-de-usuario',
      refreshToken: null,
      accessExpiresAt: new Date(1801872000 * 1000),
      refreshExpiresAt: null,
      reauthAt: new Date(1804464000 * 1000),
      scopes: expect.arrayContaining([...REQUIRED_SCOPES.META_FACEBOOK]),
    });

    expect(urls.map((url) => url.pathname)).toEqual([
      '/v27.0/oauth/access_token',
      '/v27.0/oauth/access_token',
      '/v27.0/debug_token',
    ]);
    expect(urls[0]!.searchParams.get('code')).toBe('codigo');
    expect(urls[0]!.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(urls[1]!.searchParams.get('grant_type')).toBe('fb_exchange_token');
    expect(urls[1]!.searchParams.get('fb_exchange_token')).toBe('token-curto-de-usuario');
    expect(urls[2]!.searchParams.get('input_token')).toBe('token-longo-de-usuario');
    expect(urls[2]!.searchParams.get('access_token')).toBe(`${APP_ID}|${SECRET}`);
  });

  it('[CON-01.6] devolve só os escopos concedidos', async () => {
    const debug = fixture('debug-token-user');
    debug.data.scopes = ['pages_show_list'];
    graph(ok('token-short'), ok('token-long'), { body: debug });
    await expect(exchange()).resolves.toMatchObject({ scopes: ['pages_show_list'] });
  });

  it('[CON-05.1] sem janela de acesso a dados, `reauth_at` é nulo; `expires_at` 0 não vence', async () => {
    const debug = fixture('debug-token-user');
    debug.data.expires_at = 0;
    delete debug.data.data_access_expires_at;
    graph(ok('token-short'), ok('token-long'), { body: debug });
    await expect(exchange()).resolves.toMatchObject({ reauthAt: null, accessExpiresAt: null });
  });

  it('[CON-05.1] o Facebook não renova nem revoga sem a pessoa', () => {
    expect(provider.provider).toBe('META_FACEBOOK');
    expect(provider.usesPkce).toBe(false);
    expect('refresh' in provider).toBe(false);
    expect('revoke' in provider).toBe(false);
  });

  it('[CON-NF2] resposta fora do formato é falha temporária', async () => {
    graph({ body: { inesperado: true } });
    await expect(exchange()).rejects.toMatchObject({ kind: 'BAD_RESPONSE' });
  });
});

describe('[CON-02.1] contas do login do Facebook', () => {
  it('[CON-02.3] Página e Instagram vinculado são itens separados, com o token da Página', async () => {
    graph(ok('accounts-page-1'), { body: { data: [] } });
    await expect(provider.listCandidates(grant)).resolves.toEqual([
      {
        platform: 'FACEBOOK',
        type: 'FACEBOOK_PAGE',
        externalId: '100000000000001',
        name: 'Clínica Teste',
        username: null,
        pictureUrl: 'https://scontent.xx.fbcdn.net/pagina-1.jpg',
        accessToken: 'token-da-pagina-1',
        ineligibleReason: null,
      },
      {
        platform: 'INSTAGRAM',
        type: 'INSTAGRAM_BUSINESS',
        externalId: '17840000000000001',
        name: 'Clínica Teste IG',
        username: 'clinicateste',
        pictureUrl: 'https://scontent.cdninstagram.com/ig-1.jpg',
        accessToken: 'token-da-pagina-1',
        ineligibleReason: null,
      },
    ]);
  });

  it('[CON-02.1] Página sem CREATE_CONTENT não é elegível; segue a paginação pelo cursor', async () => {
    const urls = graph(ok('accounts-page-1'), ok('accounts-page-2'));
    const candidates = await provider.listCandidates(grant);

    expect(candidates).toHaveLength(3);
    expect(candidates[2]).toMatchObject({
      externalId: '100000000000002',
      pictureUrl: null,
      ineligibleReason: 'Você precisa poder publicar nesta Página',
    });
    expect(urls).toHaveLength(2);
    for (const url of urls) {
      expect(url.origin + url.pathname).toBe('https://graph.facebook.com/v27.0/me/accounts');
      expect(url.searchParams.get('appsecret_proof')).toBe(appSecretProof(grant.accessToken, SECRET));
      expect(url.searchParams.get('fields')).toContain('instagram_business_account{');
    }
    expect(urls[0]!.searchParams.get('after')).toBeNull();
    expect(urls[1]!.searchParams.get('after')).toBe('cursor-2');
  });
});

describe('[CON-05.3] verificação de saúde', () => {
  it('[CON-05.3] confere o token da Página e devolve nome, foto, escopos e validade', async () => {
    const urls = graph(ok('debug-token-page'), ok('page'));
    await expect(provider.checkAccount(checkPage)).resolves.toEqual({
      name: 'Clínica Teste Renomeada',
      username: null,
      pictureUrl: 'https://scontent.xx.fbcdn.net/pagina-1-nova.jpg',
      scopes: expect.arrayContaining([...REQUIRED_SCOPES.META_FACEBOOK]),
      reauthAt: new Date(1804464000 * 1000),
    });
    // O token do usuário vence em ~60 dias; o da Página não: a saúde usa o da Página.
    expect(urls[0]!.searchParams.get('input_token')).toBe('token-da-pagina-1');
    expect(urls[1]!.pathname).toBe('/v27.0/100000000000001');
    expect(urls[1]!.searchParams.get('access_token')).toBe('token-da-pagina-1');
    expect(urls[1]!.searchParams.get('appsecret_proof')).toBe(appSecretProof('token-da-pagina-1', SECRET));
  });

  it('[CON-05.3] confere o Instagram vinculado', async () => {
    const urls = graph(ok('debug-token-page'), ok('instagram'));
    await expect(
      provider.checkAccount({ ...checkPage, platform: 'INSTAGRAM', externalId: '17840000000000001' }),
    ).resolves.toMatchObject({
      name: 'Clínica Teste IG',
      username: 'clinicateste',
      pictureUrl: 'https://scontent.cdninstagram.com/ig-1.jpg',
    });
    expect(urls[1]!.searchParams.get('fields')).toBe('id,username,name,profile_picture_url');
  });

  it('[CON-05.3] debug_token inválido leva o motivo do subcódigo', async () => {
    graph({ body: { data: { is_valid: false, error: { code: 190, subcode: 460 }, scopes: [] } } });
    await expect(provider.checkAccount(checkPage)).rejects.toMatchObject({ reason: 'PASSWORD_CHANGED' });
  });

  it.each([
    ['passwordChanged', 'PASSWORD_CHANGED'],
    ['appRemoved', 'TOKEN_REVOKED'],
    ['expired', 'TOKEN_EXPIRED'],
    ['invalidToken', 'AUTH_ERROR'],
    ['permissionApi', 'PERMISSION_REMOVED'],
    ['permissionDenied', 'PERMISSION_REMOVED'],
    ['objectGone', 'ACCOUNT_UNAVAILABLE'],
  ])('[CON-05.3] erro %s vira %s', async (name, reason) => {
    graph(ok('debug-token-page'), fail(name));
    const error = await provider.checkAccount(checkPage).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderAuthError);
    expect(error).toMatchObject({ reason });
  });

  it.each([401, 403])('[CON-05.3] outro %i vira AUTH_ERROR', async (status) => {
    graph(ok('debug-token-page'), { status, body: {} });
    await expect(provider.checkAccount(checkPage)).rejects.toMatchObject({ reason: 'AUTH_ERROR' });
  });

  it.each([
    ['rateLimit', 'RATE_LIMITED'],
    ['pageRateLimit', 'RATE_LIMITED'],
    ['transient', 'SERVER_ERROR'],
    ['badParameter', 'BAD_RESPONSE'],
  ])('[CON-05.2] erro %s é temporário (%s) e não derruba a conta', async (name, kind) => {
    graph(ok('debug-token-page'), fail(name));
    const error = await provider.checkAccount(checkPage).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderTemporaryError);
    expect(error).toMatchObject({ kind });
  });

  it('[CON-05.2] app token recusado no debug_token não derruba a conta', async () => {
    // O erro é do nosso app (segredo trocado, por exemplo), não do acesso da pessoa.
    graph(fail('invalidToken'));
    await expect(provider.checkAccount(checkPage)).rejects.toBeInstanceOf(ProviderTemporaryError);
  });
});
