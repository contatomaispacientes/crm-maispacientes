/** Contrato do Unified Login (ADR-019) contra respostas em `test/fixtures/social/meta-instagram/`. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REQUIRED_SCOPES } from '@crmsociais/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appSecretProof } from './http';
import { MetaInstagramProvider } from './meta-instagram.provider';
import { ProviderAuthError, ProviderTemporaryError, type ProviderGrant } from './social-provider';

const APP_ID = '111111111111111';
const SECRET = 'segredo-do-app';
const CONFIG_ID = '333333333333333';
const REDIRECT = 'https://app.exemplo.test/api/v1/oauth/meta-instagram/callback';
const TOKEN = 'token-de-usuario-de-sistema';

const FIXTURES = join(__dirname, '../../../test/fixtures/social');
const fixture = (name: string, dir = 'meta-instagram') =>
  JSON.parse(readFileSync(join(FIXTURES, dir, `${name}.json`), 'utf8'));
// O mapa de erro é o mesmo da Meta nos dois provedores (`meta-graph.ts`).
const errors = fixture('errors', 'meta-facebook');

const provider = new MetaInstagramProvider({ appId: APP_ID, appSecret: SECRET, configId: CONFIG_ID });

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
const debugWith = (data: Record<string, unknown>): Reply => {
  const debug = fixture('debug-token');
  Object.assign(debug.data, data);
  return { body: debug };
};

const grant: ProviderGrant = {
  externalUserId: '700000000000001',
  accessToken: TOKEN,
  refreshToken: null,
  accessExpiresAt: null,
  refreshExpiresAt: null,
  reauthAt: null,
  scopes: [...REQUIRED_SCOPES.META_INSTAGRAM],
};

const check = {
  grant,
  platform: 'INSTAGRAM' as const,
  externalId: '17840000000000001',
  accountToken: null,
};

const exchange = () => provider.exchangeCode({ code: 'codigo', redirectUri: REDIRECT });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('[CON-02.2] consentimento do Instagram sem Página', () => {
  it('[CON-01.1] leva ao Login do Facebook para Empresas com a configuração, sem `scope`', () => {
    const url = new URL(provider.authorizeUrl({ state: 's.1', redirectUri: REDIRECT }));
    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v27.0/dialog/oauth');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: APP_ID,
      redirect_uri: REDIRECT,
      state: 's.1',
      response_type: 'code',
      config_id: CONFIG_ID,
      override_default_response_type: 'true',
    });
    expect(url.toString()).not.toContain(SECRET);
  });

  it('[CON-05.1] o Unified Login não renova nem revoga, e não usa PKCE', () => {
    expect(provider.provider).toBe('META_INSTAGRAM');
    expect(provider.usesPkce).toBe(false);
    expect('refresh' in provider).toBe(false);
    expect('revoke' in provider).toBe(false);
  });
});

describe('[CON-02.2] troca do código', () => {
  it('[CON-01.6] troca o código sem token longo e lê os escopos concedidos', async () => {
    const urls = graph(ok('token'), ok('debug-token'));

    await expect(exchange()).resolves.toEqual({
      externalUserId: '700000000000001',
      accessToken: TOKEN,
      refreshToken: null,
      accessExpiresAt: null,
      refreshExpiresAt: null,
      reauthAt: null,
      scopes: expect.arrayContaining([...REQUIRED_SCOPES.META_INSTAGRAM]),
    });

    expect(urls.map((url) => url.origin + url.pathname)).toEqual([
      'https://graph.facebook.com/v27.0/oauth/access_token',
      'https://graph.facebook.com/v27.0/debug_token',
    ]);
    expect(urls[0]!.searchParams.get('code')).toBe('codigo');
    expect(urls[0]!.searchParams.get('client_id')).toBe(APP_ID);
    expect(urls[0]!.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(urls[0]!.searchParams.get('grant_type')).toBeNull();
    expect(urls[1]!.searchParams.get('input_token')).toBe(TOKEN);
  });

  it('[CON-01.6] escopos pela metade voltam como concedidos', async () => {
    graph(ok('token'), debugWith({ scopes: ['instagram_basic'] }));
    await expect(exchange()).resolves.toMatchObject({ scopes: ['instagram_basic'] });
  });

  it('[CON-04.2] a validade mostrada é o primeiro prazo que vier', async () => {
    graph(ok('token'), debugWith({ expires_at: 1801872000, data_access_expires_at: 1804464000 }));
    await expect(exchange()).resolves.toMatchObject({
      accessExpiresAt: new Date(1801872000 * 1000),
      reauthAt: new Date(1801872000 * 1000),
    });

    graph(ok('token'), debugWith({ expires_at: 0, data_access_expires_at: 1804464000 }));
    await expect(exchange()).resolves.toMatchObject({
      accessExpiresAt: null,
      reauthAt: new Date(1804464000 * 1000),
    });
  });

  it('[CON-NF2] debug_token sem usuário ou resposta fora do formato é falha temporária', async () => {
    graph(ok('token'), debugWith({ user_id: undefined }));
    await expect(exchange()).rejects.toMatchObject({ kind: 'BAD_RESPONSE' });
    graph({ body: { inesperado: true } });
    await expect(exchange()).rejects.toMatchObject({ kind: 'BAD_RESPONSE' });
  });
});

describe('[CON-02.1] contas do Instagram sem Página', () => {
  it('[CON-02.1] cada conta do portfólio é um Instagram profissional elegível; segue o cursor', async () => {
    const urls = graph(ok('assigned-page-1'), ok('assigned-page-2'));

    await expect(provider.listCandidates(grant)).resolves.toEqual([
      {
        platform: 'INSTAGRAM',
        type: 'INSTAGRAM_BUSINESS',
        externalId: '17840000000000001',
        name: 'Clínica Teste IG',
        username: 'clinicateste',
        pictureUrl: 'https://scontent.cdninstagram.com/ig-1.jpg',
        accessToken: null,
        ineligibleReason: null,
      },
      {
        platform: 'INSTAGRAM',
        type: 'INSTAGRAM_BUSINESS',
        externalId: '17840000000000002',
        name: 'drsemnome',
        username: 'drsemnome',
        pictureUrl: null,
        accessToken: null,
        ineligibleReason: null,
      },
    ]);

    expect(urls).toHaveLength(2);
    for (const url of urls) {
      expect(url.origin + url.pathname).toBe(
        'https://graph.facebook.com/v27.0/me/assigned_instagram_accounts',
      );
      expect(url.searchParams.get('fields')).toBe('id,username,name,profile_picture_url');
      expect(url.searchParams.get('appsecret_proof')).toBe(appSecretProof(TOKEN, SECRET));
    }
    expect(urls[0]!.searchParams.get('after')).toBeNull();
    expect(urls[1]!.searchParams.get('after')).toBe('cursor-2');
  });

  it('[CON-01.7] portfólio sem conta do Instagram devolve a lista vazia', async () => {
    graph({ body: { data: [] } });
    await expect(provider.listCandidates(grant)).resolves.toEqual([]);
  });

  it('[CON-02.5] o id externo é o mesmo id de conta do caminho pelo Facebook', async () => {
    graph(ok('assigned-page-1'), ok('assigned-page-2'));
    const [candidate] = await provider.listCandidates(grant);
    expect(candidate!.externalId).toBe(fixture('instagram', 'meta-facebook').id);
  });
});

describe('[CON-05.3] verificação de saúde', () => {
  it('[CON-05.5] confere o token do portfólio e devolve nome, foto, escopos e validade', async () => {
    const urls = graph(ok('debug-token'), ok('instagram'));
    await expect(provider.checkAccount(check)).resolves.toEqual({
      name: 'Clínica Teste IG Renomeada',
      username: 'clinicateste',
      pictureUrl: 'https://scontent.cdninstagram.com/ig-1-nova.jpg',
      scopes: expect.arrayContaining([...REQUIRED_SCOPES.META_INSTAGRAM]),
      reauthAt: null,
    });
    expect(urls[0]!.searchParams.get('input_token')).toBe(TOKEN);
    expect(urls[1]!.pathname).toBe('/v27.0/17840000000000001');
    expect(urls[1]!.searchParams.get('appsecret_proof')).toBe(appSecretProof(TOKEN, SECRET));
  });

  it('[CON-05.3] debug_token inválido leva o motivo do subcódigo', async () => {
    graph(debugWith({ is_valid: false, error: { code: 190, subcode: 458 } }));
    await expect(provider.checkAccount(check)).rejects.toMatchObject({ reason: 'TOKEN_REVOKED' });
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
    graph(ok('debug-token'), fail(name));
    const error = await provider.checkAccount(check).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderAuthError);
    expect(error).toMatchObject({ reason });
  });

  it.each([
    ['rateLimit', 'RATE_LIMITED'],
    ['transient', 'SERVER_ERROR'],
    ['badParameter', 'BAD_RESPONSE'],
  ])('[CON-05.2] erro %s é temporário (%s) e não derruba a conta', async (name, kind) => {
    graph(ok('debug-token'), fail(name));
    const error = await provider.checkAccount(check).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderTemporaryError);
    expect(error).toMatchObject({ kind });
  });
});
