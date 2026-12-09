/** Contrato do Login Kit do TikTok contra respostas em `test/fixtures/social/tiktok/`. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REQUIRED_SCOPES } from '@crmsociais/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProviderAuthError, ProviderTemporaryError, type ProviderGrant } from './social-provider';
import { TikTokProvider } from './tiktok.provider';

const CLIENT_KEY = 'aw-fake-client-key';
const SECRET = 'segredo-do-app';
const REDIRECT = 'https://app.exemplo.test/api/v1/oauth/tiktok/callback';
const NOW = new Date('2026-12-09T12:00:00.000Z');

const fixture = (name: string) =>
  JSON.parse(readFileSync(join(__dirname, '../../../test/fixtures/social/tiktok', `${name}.json`), 'utf8'));
const errors = fixture('errors');

const provider = new TikTokProvider({ clientKey: CLIENT_KEY, clientSecret: SECRET }, () => NOW);

type Reply = { status?: number; body: unknown };
type Call = { url: URL; method: string; headers: Headers; form: URLSearchParams | null };

/** Responde as chamadas na ordem e guarda o que foi pedido. */
const tiktok = (...replies: Reply[]) => {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      calls.push({
        url: new URL(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        form: init?.body instanceof URLSearchParams ? init.body : null,
      });
      const reply = replies[calls.length - 1];
      if (!reply) throw new Error('chamada a mais');
      return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
    }),
  );
  return calls;
};

const ok = (name: string): Reply => ({ body: fixture(name) });
const fail = (name: string, status = 400): Reply => ({ status, body: errors[name] });

const grant: ProviderGrant = {
  externalUserId: '-000fake-open-id',
  accessToken: 'act.fake-access-token-1',
  refreshToken: 'rft.fake-refresh-token-1',
  accessExpiresAt: new Date('2026-12-09T12:30:00.000Z'),
  refreshExpiresAt: new Date('2027-06-01T00:00:00.000Z'),
  reauthAt: new Date('2027-06-01T00:00:00.000Z'),
  scopes: [...REQUIRED_SCOPES.TIKTOK],
};

const check = (externalId = '-000fake-open-id') =>
  provider.checkAccount({ grant, platform: 'TIKTOK', externalId, accountToken: null });

/** Nenhuma mensagem de erro carrega token, segredo ou código (CON-11.5). */
const expectClean = (error: unknown) => {
  const text = `${String(error)} ${JSON.stringify(error)}`;
  for (const secret of [SECRET, grant.accessToken, grant.refreshToken!, 'codigo']) {
    expect(text).not.toContain(secret);
  }
};

const rejection = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    expectClean(error);
    return error;
  }
  throw new Error('esperava uma falha');
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('[CON-01.1] consentimento do TikTok', () => {
  it('[CON-01.1] leva ao Login Kit com os escopos de publicar e de métricas', () => {
    const url = new URL(provider.authorizeUrl({ state: 's.1', redirectUri: REDIRECT }));
    expect(url.origin + url.pathname).toBe('https://www.tiktok.com/v2/auth/authorize/');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_key: CLIENT_KEY,
      response_type: 'code',
      scope: 'user.info.basic,user.info.stats,video.publish,video.list',
      redirect_uri: REDIRECT,
      state: 's.1',
    });
    expect(url.toString()).not.toContain(SECRET);
  });

  it('[CON-11.1] app Web sem PKCE: nada de desafio na URL nem verificador na troca', async () => {
    expect(provider.usesPkce).toBe(false);
    const url = new URL(provider.authorizeUrl({ state: 's.1', redirectUri: REDIRECT, codeChallenge: 'x' }));
    expect(url.searchParams.has('code_challenge')).toBe(false);
    const calls = tiktok(ok('token'));
    await provider.exchangeCode({ code: 'codigo', redirectUri: REDIRECT, codeVerifier: 'v' });
    expect(calls[0]!.form!.has('code_verifier')).toBe(false);
  });
});

describe('[CON-01.2] troca do código', () => {
  it('[CON-01.2] troca por POST com o segredo no corpo e lê prazos e escopos da resposta', async () => {
    const calls = tiktok(ok('token'));
    const result = await provider.exchangeCode({ code: 'codigo', redirectUri: REDIRECT });

    const [call] = calls;
    expect(call!.method).toBe('POST');
    expect(call!.url.toString()).toBe('https://open.tiktokapis.com/v2/oauth/token/');
    expect(call!.url.search).toBe('');
    expect(Object.fromEntries(call!.form!)).toEqual({
      client_key: CLIENT_KEY,
      client_secret: SECRET,
      grant_type: 'authorization_code',
      code: 'codigo',
      redirect_uri: REDIRECT,
    });
    expect(result).toEqual({
      externalUserId: '-000fake-open-id',
      accessToken: 'act.fake-access-token-1',
      refreshToken: 'rft.fake-refresh-token-1',
      accessExpiresAt: new Date(NOW.getTime() + 7200 * 1000),
      refreshExpiresAt: new Date(NOW.getTime() + 15552000 * 1000),
      reauthAt: new Date(NOW.getTime() + 15552000 * 1000),
      scopes: [...REQUIRED_SCOPES.TIKTOK],
    });
  });

  it('[CON-01.6] escopos concedidos pela metade voltam como vieram', async () => {
    tiktok({ body: { ...fixture('token'), scope: 'user.info.basic,video.list' } });
    const result = await provider.exchangeCode({ code: 'codigo', redirectUri: REDIRECT });
    expect(result.scopes).toEqual(['user.info.basic', 'video.list']);
  });

  it.each([
    ['com HTTP 400', 400],
    ['mesmo com HTTP 200', 200],
  ])('[CON-01.9] código recusado %s é falha do retorno, sem segredo no erro', async (_, status) => {
    tiktok(fail('invalid_request', status));
    const error = await rejection(provider.exchangeCode({ code: 'codigo', redirectUri: REDIRECT }));
    expect(error).toBeInstanceOf(ProviderTemporaryError);
  });

  it('[CON-01.9] resposta sem os campos do token é BAD_RESPONSE', async () => {
    tiktok({ body: { access_token: 'x' } });
    const error = await rejection(provider.exchangeCode({ code: 'codigo', redirectUri: REDIRECT }));
    expect(error).toMatchObject({ kind: 'BAD_RESPONSE' });
  });
});

describe('[CON-02.1] perfil do TikTok', () => {
  it('[CON-02.1] um TIKTOK_PROFILE, pedido com o token no cabeçalho', async () => {
    const calls = tiktok(ok('user-info'));
    const candidates = await provider.listCandidates(grant);

    expect(candidates).toEqual([
      {
        platform: 'TIKTOK',
        type: 'TIKTOK_PROFILE',
        externalId: '-000fake-open-id',
        name: 'Dra. Alfa',
        username: null,
        pictureUrl: 'https://p16-sign.tiktokcdn.com/fake-avatar.jpeg',
        accessToken: null,
        ineligibleReason: null,
      },
    ]);
    const [call] = calls;
    expect(call!.url.origin + call!.url.pathname).toBe('https://open.tiktokapis.com/v2/user/info/');
    expect(call!.url.searchParams.get('fields')).toBe('open_id,display_name,avatar_url');
    expect(call!.url.toString()).not.toContain(grant.accessToken);
    expect(call!.headers.get('Authorization')).toBe(`Bearer ${grant.accessToken}`);
  });

  it('[CON-02.1] sem nome de exibição, usa o open_id', async () => {
    tiktok({ body: { data: { user: { open_id: 'abc' } }, error: { code: 'ok' } } });
    const [candidate] = await provider.listCandidates(grant);
    expect(candidate).toMatchObject({ name: 'abc', pictureUrl: null });
  });
});

describe('[CON-05.1] renovação', () => {
  it('[CON-05.1] manda o refresh atual e grava o refresh novo com o prazo da resposta', async () => {
    const calls = tiktok(ok('refresh'));
    const fresh = await provider.refresh(grant);

    expect(Object.fromEntries(calls[0]!.form!)).toEqual({
      client_key: CLIENT_KEY,
      client_secret: SECRET,
      grant_type: 'refresh_token',
      refresh_token: 'rft.fake-refresh-token-1',
    });
    expect(fresh).toMatchObject({
      accessToken: 'act.fake-access-token-2',
      refreshToken: 'rft.fake-refresh-token-2',
      accessExpiresAt: new Date(NOW.getTime() + 7200 * 1000),
      refreshExpiresAt: new Date(NOW.getTime() + 15000000 * 1000),
      reauthAt: new Date(NOW.getTime() + 15000000 * 1000),
    });
  });

  it('[CON-05.3] refresh recusado antes do prazo → TOKEN_REVOKED', async () => {
    tiktok(fail('invalid_grant'));
    const error = await rejection(provider.refresh(grant));
    expect(error).toEqual(new ProviderAuthError('TOKEN_REVOKED'));
  });

  it('[CON-05.3] refresh recusado depois do prazo → TOKEN_EXPIRED', async () => {
    tiktok(fail('invalid_grant', 200));
    const error = await rejection(
      provider.refresh({ ...grant, refreshExpiresAt: new Date('2026-12-01T00:00:00.000Z') }),
    );
    expect(error).toEqual(new ProviderAuthError('TOKEN_EXPIRED'));
  });

  it('[CON-05.3] sem refresh guardado → TOKEN_EXPIRED, sem chamar a rede', async () => {
    const calls = tiktok();
    await expect(provider.refresh({ ...grant, refreshToken: null })).rejects.toEqual(
      new ProviderAuthError('TOKEN_EXPIRED'),
    );
    expect(calls).toHaveLength(0);
  });

  it('[CON-05.2] credencial do nosso app recusada é temporária: não derruba as contas', async () => {
    tiktok(fail('invalid_client', 401));
    const error = await rejection(provider.refresh(grant));
    expect(error).toBeInstanceOf(ProviderTemporaryError);
  });

  it('[CON-05.2] 5xx e 429 na renovação são temporários', async () => {
    tiktok({ status: 503, body: {} });
    await expect(provider.refresh(grant)).rejects.toMatchObject({ kind: 'SERVER_ERROR' });
    tiktok({ status: 429, body: {} });
    await expect(provider.refresh(grant)).rejects.toMatchObject({ kind: 'RATE_LIMITED' });
  });
});

describe('[CON-05.3] verificação e mapa de erros', () => {
  it('[CON-05.5] perfil que responde atualiza nome e foto; validade é o prazo do refresh', async () => {
    tiktok(ok('user-info'));
    expect(await check()).toEqual({
      name: 'Dra. Alfa',
      username: null,
      pictureUrl: 'https://p16-sign.tiktokcdn.com/fake-avatar.jpeg',
      scopes: [...REQUIRED_SCOPES.TIKTOK],
      reauthAt: grant.refreshExpiresAt,
    });
  });

  it('[CON-05.3] outro open_id no login → ACCOUNT_UNAVAILABLE', async () => {
    tiktok(ok('user-info'));
    await expect(check('outro-open-id')).rejects.toEqual(new ProviderAuthError('ACCOUNT_UNAVAILABLE'));
  });

  it.each([
    ['access_token_invalid', 401, 'TOKEN_REVOKED'],
    ['scope_not_authorized', 401, 'PERMISSION_REMOVED'],
  ] as const)('[CON-05.3] %s → %s', async (name, status, reason) => {
    tiktok(fail(name, status));
    const error = await rejection(check());
    expect(error).toEqual(new ProviderAuthError(reason));
  });

  it('[CON-05.2] access_token_invalid com o acesso já vencido é temporário (a renovação resolve)', async () => {
    tiktok(fail('access_token_invalid', 401));
    const error = await rejection(
      provider.checkAccount({
        grant: { ...grant, accessExpiresAt: new Date('2026-12-09T11:00:00.000Z') },
        platform: 'TIKTOK',
        externalId: '-000fake-open-id',
        accountToken: null,
      }),
    );
    expect(error).toBeInstanceOf(ProviderTemporaryError);
  });

  it('[CON-05.3] outro 401 sem código conhecido → AUTH_ERROR', async () => {
    tiktok({ status: 401, body: { error: { code: 'algo_novo' } } });
    await expect(check()).rejects.toEqual(new ProviderAuthError('AUTH_ERROR'));
  });

  it('[CON-05.2] limite de uso no corpo é RATE_LIMITED; falha interna é temporária', async () => {
    tiktok(fail('rate_limit_exceeded', 200));
    await expect(check()).rejects.toMatchObject({ kind: 'RATE_LIMITED' });
    tiktok(fail('internal_error', 500));
    await expect(check()).rejects.toMatchObject({ kind: 'SERVER_ERROR' });
  });
});

describe('[CON-08.4] revogação ao desconectar', () => {
  it('[CON-08.2] revoga o token do perfil por POST, com o token só no corpo', async () => {
    const calls = tiktok({ body: {} });
    await provider.revoke(grant);
    const [call] = calls;
    expect(call!.method).toBe('POST');
    expect(call!.url.toString()).toBe('https://open.tiktokapis.com/v2/oauth/revoke/');
    expect(Object.fromEntries(call!.form!)).toEqual({
      client_key: CLIENT_KEY,
      client_secret: SECRET,
      token: grant.accessToken,
    });
  });

  const expiredAccess = { ...grant, accessExpiresAt: new Date('2026-12-09T10:00:00.000Z') };

  it('[CON-08.2] com o acesso vencido, renova antes e revoga com o token novo', async () => {
    const calls = tiktok(ok('refresh'), { body: {} });
    await provider.revoke(expiredAccess);
    expect(calls.map((c) => c.url.pathname)).toEqual(['/v2/oauth/token/', '/v2/oauth/revoke/']);
    expect(calls[1]!.form!.get('token')).toBe('act.fake-access-token-2');
  });

  it('[CON-08.2] refresh já recusado: nada a revogar, a desconexão segue', async () => {
    const calls = tiktok(fail('invalid_grant'));
    await expect(provider.revoke(expiredAccess)).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it('[CON-08.4] revogação recusada é uma falha temporária, sem token no erro', async () => {
    tiktok(fail('invalid_request'));
    const error = await rejection(provider.revoke(grant));
    expect(error).toBeInstanceOf(ProviderTemporaryError);
  });
});
