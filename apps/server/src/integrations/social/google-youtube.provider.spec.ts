/** Contrato do OAuth do Google e da YouTube Data API contra respostas em `test/fixtures/social/google/`. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REQUIRED_SCOPES } from '@crmsociais/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GoogleYouTubeProvider } from './google-youtube.provider';
import { ProviderAuthError, ProviderTemporaryError, type ProviderGrant } from './social-provider';

const CLIENT_ID = 'fake-client-id.apps.googleusercontent.com';
const SECRET = 'segredo-do-app';
const REDIRECT = 'https://app.exemplo.test/api/v1/oauth/google/callback';
const NOW = new Date('2026-12-09T12:00:00.000Z');

const fixture = (name: string) =>
  JSON.parse(readFileSync(join(__dirname, '../../../test/fixtures/social/google', `${name}.json`), 'utf8'));
const errors = fixture('errors');

const provider = new GoogleYouTubeProvider({ clientId: CLIENT_ID, clientSecret: SECRET }, () => NOW);

type Reply = { status?: number; body: unknown };
type Call = { url: URL; method: string; headers: Headers; form: URLSearchParams | null };

/** Responde as chamadas na ordem e guarda o que foi pedido. */
const google = (...replies: Reply[]) => {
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
  externalUserId: '100000000000000000001',
  accessToken: 'ya29.fake-access-token-1',
  refreshToken: '1//fake-refresh-token',
  accessExpiresAt: new Date('2026-12-09T12:30:00.000Z'),
  refreshExpiresAt: null,
  reauthAt: null,
  scopes: [...REQUIRED_SCOPES.GOOGLE],
};

const check = (externalId = 'UCfakeChannel0000000001', overrides: Partial<ProviderGrant> = {}) =>
  provider.checkAccount({
    grant: { ...grant, ...overrides },
    platform: 'YOUTUBE',
    externalId,
    accountToken: null,
  });

const exchange = () =>
  provider.exchangeCode({ code: 'codigo', redirectUri: REDIRECT, codeVerifier: 'verificador' });

/** Nenhuma mensagem de erro carrega token, segredo ou código (CON-11.5). */
const rejection = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    const text = `${String(error)} ${JSON.stringify(error)}`;
    for (const secret of [SECRET, grant.accessToken, grant.refreshToken!, 'codigo', 'verificador']) {
      expect(text).not.toContain(secret);
    }
    return error;
  }
  throw new Error('esperava uma falha');
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('[CON-01.1] consentimento do Google', () => {
  it('[CON-01.1] [CON-11.1] pede os escopos do YouTube, acesso offline e o desafio PKCE', () => {
    const url = new URL(
      provider.authorizeUrl({ state: 's.1', redirectUri: REDIRECT, codeChallenge: 'desafio' }),
    );
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      response_type: 'code',
      scope: ['openid', ...REQUIRED_SCOPES.GOOGLE].join(' '),
      state: 's.1',
      access_type: 'offline',
      prompt: 'consent',
      code_challenge: 'desafio',
      code_challenge_method: 'S256',
    });
    expect(url.toString()).not.toContain(SECRET);
    expect(provider.usesPkce).toBe(true);
  });

  it('[CON-11.1] sem o desafio PKCE não monta a URL', () => {
    expect(() => provider.authorizeUrl({ state: 's.1', redirectUri: REDIRECT })).toThrow(/PKCE/);
  });
});

describe('[CON-01.2] troca do código', () => {
  it('[CON-01.2] troca com o verificador e lê o sub, os prazos e os escopos', async () => {
    const calls = google(ok('token'));
    const result = await exchange();

    const [call] = calls;
    expect(call!.method).toBe('POST');
    expect(call!.url.toString()).toBe('https://oauth2.googleapis.com/token');
    expect(Object.fromEntries(call!.form!)).toEqual({
      client_id: CLIENT_ID,
      client_secret: SECRET,
      grant_type: 'authorization_code',
      code: 'codigo',
      redirect_uri: REDIRECT,
      code_verifier: 'verificador',
    });
    expect(result).toEqual({
      externalUserId: '100000000000000000001',
      accessToken: 'ya29.fake-access-token-1',
      refreshToken: '1//fake-refresh-token',
      accessExpiresAt: new Date(NOW.getTime() + 3599 * 1000),
      refreshExpiresAt: null,
      // CON-04.2: "renovação automática".
      reauthAt: null,
      scopes: ['openid', ...REQUIRED_SCOPES.GOOGLE],
    });
  });

  it('[CON-01.6] escopos concedidos pela metade voltam como vieram', async () => {
    google({
      body: { ...fixture('token'), scope: 'openid https://www.googleapis.com/auth/youtube.readonly' },
    });
    expect((await exchange()).scopes).toEqual(['openid', 'https://www.googleapis.com/auth/youtube.readonly']);
  });

  it.each([
    ['código recusado', fail('invalid_grant')],
    ['sem refresh', { body: { ...fixture('token'), refresh_token: undefined } }],
    ['sem id_token', { body: { ...fixture('token'), id_token: undefined } }],
    ['id_token ilegível', { body: { ...fixture('token'), id_token: 'a.%%%.c' } }],
  ])('[CON-01.9] %s é falha do retorno, sem segredo no erro', async (_, reply) => {
    google(reply);
    expect(await rejection(exchange())).toBeInstanceOf(ProviderTemporaryError);
  });
});

describe('[CON-02.1] canais do YouTube', () => {
  it('[CON-02.1] um YOUTUBE_CHANNEL por canal, com o token no cabeçalho', async () => {
    const calls = google(ok('channels'));
    const candidates = await provider.listCandidates(grant);

    expect(candidates).toEqual([
      {
        platform: 'YOUTUBE',
        type: 'YOUTUBE_CHANNEL',
        externalId: 'UCfakeChannel0000000001',
        name: 'Dra. Alfa',
        username: 'dra.alfa',
        pictureUrl: 'https://yt3.ggpht.com/fake-medium',
        accessToken: null,
        ineligibleReason: null,
      },
      {
        platform: 'YOUTUBE',
        type: 'YOUTUBE_CHANNEL',
        externalId: 'UCfakeChannel0000000002',
        name: 'Clínica Alfa',
        username: null,
        pictureUrl: 'https://yt3.ggpht.com/fake-default-2',
        accessToken: null,
        ineligibleReason: null,
      },
    ]);
    const [call] = calls;
    expect(call!.url.origin + call!.url.pathname).toBe('https://www.googleapis.com/youtube/v3/channels');
    expect(call!.url.searchParams.get('mine')).toBe('true');
    expect(call!.url.toString()).not.toContain(grant.accessToken);
    expect(call!.headers.get('Authorization')).toBe(`Bearer ${grant.accessToken}`);
  });

  it('[CON-01.7] conta Google sem canal → lista vazia (vira NO_ELIGIBLE_ACCOUNTS com a dica)', async () => {
    google(ok('channels-empty'));
    expect(await provider.listCandidates(grant)).toEqual([]);
  });

  it('[CON-01.7] youtubeSignupRequired também é "sem canal", não plataforma fora', async () => {
    google({ status: 401, body: { error: { code: 401, errors: [{ reason: 'youtubeSignupRequired' }] } } });
    expect(await provider.listCandidates(grant)).toEqual([]);
  });
});

describe('[CON-05.1] renovação no uso', () => {
  it('[CON-05.1] renova com o refresh e mantém o refresh atual quando o Google não manda outro', async () => {
    const calls = google(ok('refresh'));
    const fresh = await provider.refresh(grant);

    expect(Object.fromEntries(calls[0]!.form!)).toEqual({
      client_id: CLIENT_ID,
      client_secret: SECRET,
      grant_type: 'refresh_token',
      refresh_token: '1//fake-refresh-token',
    });
    expect(fresh).toEqual({
      ...grant,
      accessToken: 'ya29.fake-access-token-2',
      accessExpiresAt: new Date(NOW.getTime() + 3599 * 1000),
      scopes: ['openid', ...REQUIRED_SCOPES.GOOGLE],
    });
  });

  it('[CON-05.3] invalid_grant → TOKEN_REVOKED', async () => {
    google(fail('invalid_grant'));
    expect(await rejection(provider.refresh(grant))).toEqual(new ProviderAuthError('TOKEN_REVOKED'));
  });

  it('[CON-05.2] credencial do nosso app recusada é temporária: não derruba as contas', async () => {
    google(fail('invalid_client', 401));
    expect(await rejection(provider.refresh(grant))).toBeInstanceOf(ProviderTemporaryError);
  });

  it('[CON-08.2] desconectar não revoga no Google (derrubaria outros canais da conta)', () => {
    expect((provider as { revoke?: unknown }).revoke).toBeUndefined();
  });
});

describe('[CON-05.3] verificação e mapa de erros', () => {
  it('[CON-05.5] confere escopos e canal; validade segue "renovação automática"', async () => {
    const calls = google(ok('token-info'), ok('channels'));
    expect(await check()).toEqual({
      name: 'Dra. Alfa',
      username: 'dra.alfa',
      pictureUrl: 'https://yt3.ggpht.com/fake-medium',
      scopes: ['openid', ...REQUIRED_SCOPES.GOOGLE],
      reauthAt: null,
    });
    // O token vai no corpo do tokeninfo, nunca na URL.
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url.search).toBe('');
    expect(calls[0]!.form!.get('access_token')).toBe(grant.accessToken);
  });

  it('[CON-05.3] canal que saiu da conta → ACCOUNT_UNAVAILABLE', async () => {
    google(ok('token-info'), ok('channels'));
    await expect(check('UCoutroCanal')).rejects.toEqual(new ProviderAuthError('ACCOUNT_UNAVAILABLE'));
  });

  it.each([
    ['com o acesso válido', grant.accessExpiresAt],
    ['com o acesso já vencido', new Date('2026-12-09T11:00:00.000Z')],
  ])(
    '[CON-05.2] token recusado no tokeninfo %s é temporário: a renovação decide o motivo',
    async (_, accessExpiresAt) => {
      google(fail('invalid_token'));
      expect(await rejection(check(undefined, { accessExpiresAt }))).toBeInstanceOf(ProviderTemporaryError);
    },
  );

  it('[CON-05.2] YouTube 401 é temporário: a renovação decide o motivo', async () => {
    google(ok('token-info'), fail('unauthorized', 401));
    expect(await rejection(check())).toBeInstanceOf(ProviderTemporaryError);
  });

  it.each([
    ['insufficientPermissions', 'PERMISSION_REMOVED'],
    ['forbidden', 'AUTH_ERROR'],
  ] as const)('[CON-05.3] YouTube 403 %s → %s', async (reason, expected) => {
    google(ok('token-info'), { status: 403, body: { error: { code: 403, errors: [{ reason }] } } });
    expect(await rejection(check())).toEqual(new ProviderAuthError(expected));
  });

  it.each(['accessNotConfigured', 'SERVICE_DISABLED', 'keyInvalid'])(
    '[CON-05.2] 403 %s é do nosso projeto: temporário, não derruba as contas',
    async (reason) => {
      google(ok('token-info'), { status: 403, body: { error: { code: 403, errors: [{ reason }] } } });
      expect(await rejection(check())).toBeInstanceOf(ProviderTemporaryError);
    },
  );

  it('[CON-05.3] identidade sem canal na verificação → ACCOUNT_UNAVAILABLE', async () => {
    google(ok('token-info'), {
      status: 401,
      body: { error: { code: 401, errors: [{ reason: 'youtubeSignupRequired' }] } },
    });
    await expect(check()).rejects.toEqual(new ProviderAuthError('ACCOUNT_UNAVAILABLE'));
  });

  it('[CON-05.2] cota estourada é RATE_LIMITED, não reconexão', async () => {
    google(ok('token-info'), fail('quota_exceeded', 403));
    await expect(check()).rejects.toMatchObject({ kind: 'RATE_LIMITED' });
  });

  it('[CON-05.2] 5xx é temporário', async () => {
    google({ status: 503, body: {} });
    await expect(check()).rejects.toMatchObject({ kind: 'SERVER_ERROR' });
  });
});
