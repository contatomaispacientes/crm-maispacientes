import { describe, expect, it, vi } from 'vitest';
import { EnvValidationError, loadEnvOrExit, META_CONFIG_IDS, parseEnv } from './env';

const VALID = {
  DATABASE_URL: 'postgresql://crm_app:segredo-db@127.0.0.1:5434/crmsociais',
  DATABASE_SYSTEM_URL: 'postgresql://crm_system:segredo-sys@127.0.0.1:5434/crmsociais',
  REDIS_URL: 'redis://127.0.0.1:6381',
  SMTP_URL: 'smtp://127.0.0.1:1026',
  MAIL_FROM: 'Mais Pacientes <nao-responda@crmsociais.local>',
  S3_ENDPOINT: 'http://127.0.0.1:9100',
  S3_ACCESS_KEY: 'chave-de-teste',
  S3_SECRET_KEY: 'segredo-s3-de-teste',
  S3_BUCKET_MEDIA: 'crm-media',
  MEDIA_PUBLIC_URL: 'http://127.0.0.1:9100/crm-media',
  HASH_SECRET: 'segredo-de-hmac-so-para-testes-0001',
  JWT_SECRET: 'segredo-de-jwt-so-para-testes-000001',
  TOKEN_ENCRYPTION_KEY: 'a1'.repeat(32),
};

function problemsOf(raw: Record<string, string | undefined>) {
  try {
    parseEnv(raw);
  } catch (error) {
    if (error instanceof EnvValidationError) return error.problems;
    throw error;
  }
  throw new Error('esperava EnvValidationError');
}

describe('[FND-01.4] variáveis de ambiente', () => {
  it('[FND-01.4] ambiente válido aplica os padrões', () => {
    const env = parseEnv(VALID);
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      PORT: 3000,
      APP_URL: 'http://localhost:5173',
      LOG_LEVEL: 'info',
      DATABASE_URL: VALID.DATABASE_URL,
      REDIS_URL: VALID.REDIS_URL,
    });
  });

  it('[FND-01.4] lista todas as obrigatórias que faltam', () => {
    const names = problemsOf({}).map((p) => p.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'DATABASE_URL',
        'DATABASE_SYSTEM_URL',
        'REDIS_URL',
        'S3_ENDPOINT',
        'S3_ACCESS_KEY',
        'S3_SECRET_KEY',
        'S3_BUCKET_MEDIA',
        'MEDIA_PUBLIC_URL',
        'HASH_SECRET',
        'JWT_SECRET',
        'TOKEN_ENCRYPTION_KEY',
      ]),
    );
  });

  it('[FND-01.4] HASH_SECRET precisa ter 32 caracteres ou mais', () => {
    expect(problemsOf({ ...VALID, HASH_SECRET: 'curto' }).map((p) => p.name)).toEqual(['HASH_SECRET']);
  });

  it('[FND-01.4] JWT_SECRET precisa ter 32 caracteres ou mais', () => {
    expect(problemsOf({ ...VALID, JWT_SECRET: 'curto' }).map((p) => p.name)).toEqual(['JWT_SECRET']);
  });

  it('[FND-01.4][FND-NF2] JWT_SECRET não pode repetir o HASH_SECRET', () => {
    expect(problemsOf({ ...VALID, JWT_SECRET: VALID.HASH_SECRET }).map((p) => p.name)).toEqual([
      'JWT_SECRET',
    ]);
  });

  it.each([
    ['curta', 'a1'.repeat(31)],
    ['longa', 'a1'.repeat(33)],
    ['fora do hex', 'zz'.repeat(32)],
  ])('[FND-01.4][FND-NF3] TOKEN_ENCRYPTION_KEY %s é recusada', (_name, value) => {
    expect(problemsOf({ ...VALID, TOKEN_ENCRYPTION_KEY: value })).toEqual([
      { name: 'TOKEN_ENCRYPTION_KEY', message: 'deve ter 64 caracteres hex' },
    ]);
  });

  it.each(['HASH_SECRET', 'JWT_SECRET'] as const)(
    '[FND-01.4][FND-NF3] TOKEN_ENCRYPTION_KEY não pode repetir o %s',
    (name) => {
      const raw = { ...VALID, [name]: VALID.TOKEN_ENCRYPTION_KEY };
      expect(problemsOf(raw).map((p) => p.name)).toEqual(['TOKEN_ENCRYPTION_KEY']);
    },
  );

  it('[FND-01.4] valores inválidos são apontados pelo nome', () => {
    const names = problemsOf({
      ...VALID,
      NODE_ENV: 'staging',
      PORT: 'abc',
      APP_URL: 'ftp://x',
      LOG_LEVEL: 'verbose',
    }).map((p) => p.name);
    expect(names.sort()).toEqual(['APP_URL', 'LOG_LEVEL', 'NODE_ENV', 'PORT']);
  });

  it('[FND-01.4] DATABASE_URL precisa ser postgresql:// e REDIS_URL redis:// ou rediss://', () => {
    const names = problemsOf({
      DATABASE_URL: 'mysql://u:p@h/db',
      DATABASE_SYSTEM_URL: 'sqlserver://h/db',
      REDIS_URL: 'http://127.0.0.1:6379',
      S3_ENDPOINT: VALID.S3_ENDPOINT,
      S3_ACCESS_KEY: VALID.S3_ACCESS_KEY,
      S3_SECRET_KEY: VALID.S3_SECRET_KEY,
      S3_BUCKET_MEDIA: VALID.S3_BUCKET_MEDIA,
      MEDIA_PUBLIC_URL: VALID.MEDIA_PUBLIC_URL,
      SMTP_URL: VALID.SMTP_URL,
      MAIL_FROM: VALID.MAIL_FROM,
      HASH_SECRET: VALID.HASH_SECRET,
      JWT_SECRET: VALID.JWT_SECRET,
      TOKEN_ENCRYPTION_KEY: VALID.TOKEN_ENCRYPTION_KEY,
    }).map((p) => p.name);
    expect(names.sort()).toEqual(['DATABASE_SYSTEM_URL', 'DATABASE_URL', 'REDIS_URL']);
    expect(parseEnv({ ...VALID, REDIS_URL: 'rediss://cache:6380' }).REDIS_URL).toBe('rediss://cache:6380');
  });

  it('[FND-01.4] SMTP_URL precisa ser smtp:// ou smtps:// e MAIL_FROM ter um endereço', () => {
    const names = problemsOf({
      ...VALID,
      SMTP_URL: 'http://127.0.0.1:1026',
      MAIL_FROM: 'Mais Pacientes',
    }).map((p) => p.name);
    expect(names.sort()).toEqual(['MAIL_FROM', 'SMTP_URL']);
    expect(parseEnv({ ...VALID, MAIL_FROM: 'nao-responda@crmsociais.local' }).MAIL_FROM).toBe(
      'nao-responda@crmsociais.local',
    );
  });

  it('[FND-13.4] SENTRY_DSN é opcional: ausente ou vazio desliga, URL inválida é apontada', () => {
    expect(parseEnv(VALID).SENTRY_DSN).toBeUndefined();
    expect(parseEnv({ ...VALID, SENTRY_DSN: '' }).SENTRY_DSN).toBeUndefined();
    expect(parseEnv({ ...VALID, SENTRY_DSN: 'https://k@o0.ingest.sentry.io/1' }).SENTRY_DSN).toContain(
      'sentry.io',
    );
    expect(problemsOf({ ...VALID, SENTRY_DSN: 'nao-e-url' }).map((p) => p.name)).toEqual(['SENTRY_DSN']);
  });

  it('[REL-03.1] REPORT_LOGO_PATH é opcional: ausente ou vazio = sem logo', () => {
    expect(parseEnv(VALID).REPORT_LOGO_PATH).toBeUndefined();
    expect(parseEnv({ ...VALID, REPORT_LOGO_PATH: '' }).REPORT_LOGO_PATH).toBeUndefined();
    expect(parseEnv({ ...VALID, REPORT_LOGO_PATH: '/app/branding/logo.png' }).REPORT_LOGO_PATH).toBe(
      '/app/branding/logo.png',
    );
  });

  it('[FND-01.4] a mensagem de erro nunca mostra o valor recebido', () => {
    const problems = problemsOf({ DATABASE_URL: 'senha-vazada-123', REDIS_URL: 'outro-segredo-456' });
    const text = new EnvValidationError(problems).message;
    expect(text).toContain('DATABASE_URL');
    expect(text).not.toContain('senha-vazada-123');
    expect(text).not.toContain('outro-segredo-456');
  });

  it('[FND-01.4] loadEnvOrExit escreve a lista no stderr e encerra com código 1', () => {
    const exit = vi.fn() as unknown as (code: number) => never;
    const write = vi.fn();
    loadEnvOrExit({ DATABASE_URL: 'segredo-xyz' }, { exit, write });
    expect(exit).toHaveBeenCalledWith(1);
    const output = write.mock.calls.map((c) => String(c[0])).join('');
    expect(output).toContain('Variáveis de ambiente inválidas');
    expect(output).toContain('DATABASE_URL');
    expect(output).toContain('REDIS_URL');
    expect(output).not.toContain('segredo-xyz');
  });
});

describe('[CON-NF2] credenciais dos apps das redes', () => {
  const PAIRS = [
    ['META_APP_ID', 'META_APP_SECRET'],
    ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'],
    ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
  ] as const;

  it('[CON-NF2] sem credenciais o ambiente é válido; vazio vale como ausente', () => {
    const blank = Object.fromEntries(
      [...PAIRS.flat(), 'META_GRAPH_VERSION', ...META_CONFIG_IDS].map((name) => [name, '']),
    );
    const env = parseEnv({ ...VALID, ...blank });
    expect(env.META_APP_ID).toBeUndefined();
    expect(env.GOOGLE_CLIENT_SECRET).toBeUndefined();
    expect(env.META_GRAPH_VERSION).toBeUndefined();
  });

  it.each(PAIRS)('[CON-NF2] %s sem %s falha e lista só o nome que falta', (id, secret) => {
    for (const [present, missing] of [
      [id, secret],
      [secret, id],
    ] as const) {
      const problems = problemsOf({ ...VALID, [present]: 'valor-que-nao-pode-aparecer' });
      expect(problems.map((p) => p.name)).toEqual([missing]);
      expect(JSON.stringify(problems)).not.toContain('valor-que-nao-pode-aparecer');
    }
  });

  it('[CON-NF2] META_GRAPH_VERSION precisa ter o formato vNN.N', () => {
    expect(problemsOf({ ...VALID, META_GRAPH_VERSION: '../x' }).map((p) => p.name)).toEqual([
      'META_GRAPH_VERSION',
    ]);
    expect(parseEnv({ ...VALID, META_GRAPH_VERSION: 'v99.0' }).META_GRAPH_VERSION).toBe('v99.0');
  });

  it.each(META_CONFIG_IDS)('[CON-NF2] %s precisa ter só dígitos', (name) => {
    const meta = { META_APP_ID: 'id', META_APP_SECRET: 'segredo' };
    expect(problemsOf({ ...VALID, ...meta, [name]: '12&x=1' }).map((p) => p.name)).toEqual([name]);
    expect(parseEnv({ ...VALID, ...meta, [name]: '1234567890' })[name]).toBe('1234567890');
  });

  it.each(META_CONFIG_IDS)('[CON-NF2] %s sem o app da Meta falha no boot', (name) => {
    const problems = problemsOf({ ...VALID, [name]: '1234567890' });
    expect(problems).toEqual([{ name: 'META_APP_ID', message: `obrigatória junto com ${name}` }]);
  });
});

describe('[AGE-NF5] concorrência das filas de publicação', () => {
  it('[AGE-NF5] ausentes ou vazias usam os padrões da Regra 12', () => {
    expect(parseEnv({ ...VALID, PUBLISH_CONCURRENCY_TIKTOK: '' })).toMatchObject({
      PUBLISH_CONCURRENCY_INSTAGRAM: 8,
      PUBLISH_CONCURRENCY_FACEBOOK: 8,
      PUBLISH_CONCURRENCY_TIKTOK: 4,
      PUBLISH_CONCURRENCY_YOUTUBE: 2,
    });
  });

  it('[AGE-NF5] valor informado substitui o padrão', () => {
    expect(parseEnv({ ...VALID, PUBLISH_CONCURRENCY_YOUTUBE: '5' }).PUBLISH_CONCURRENCY_YOUTUBE).toBe(5);
  });

  it.each(['0', '51', '2.5', 'muitos', '-1'])('[AGE-NF5] valor inválido (%s) falha no boot', (value) => {
    const problems = problemsOf({ ...VALID, PUBLISH_CONCURRENCY_FACEBOOK: value });
    expect(problems).toEqual([
      { name: 'PUBLISH_CONCURRENCY_FACEBOOK', message: 'precisa ser um inteiro de 1 a 50' },
    ]);
    const exit = vi.fn(() => undefined as never);
    const write = vi.fn();
    loadEnvOrExit({ ...VALID, PUBLISH_CONCURRENCY_FACEBOOK: value }, { exit, write });
    expect(exit).toHaveBeenCalledWith(1);
    expect(write.mock.calls[0]?.[0]).toContain('PUBLISH_CONCURRENCY_FACEBOOK');
  });
});

describe('[AGE-NF5] limitador das filas de publicação', () => {
  it('[AGE-NF5] ausentes ou vazios usam os padrões da Regra 12', () => {
    expect(parseEnv({ ...VALID, PUBLISH_QUEUE_RATE_FACEBOOK: '' })).toMatchObject({
      PUBLISH_QUEUE_RATE_INSTAGRAM: 600,
      PUBLISH_QUEUE_RATE_FACEBOOK: 600,
      PUBLISH_QUEUE_RATE_TIKTOK: 60,
      PUBLISH_QUEUE_RATE_YOUTUBE: 20,
    });
  });

  it('[AGE-NF5] valor informado substitui o padrão', () => {
    expect(parseEnv({ ...VALID, PUBLISH_QUEUE_RATE_INSTAGRAM: '1200' }).PUBLISH_QUEUE_RATE_INSTAGRAM).toBe(
      1200,
    );
  });

  it.each(['0', '6001', '2.5', 'muitos'])('[AGE-NF5] valor inválido (%s) falha no boot', (value) => {
    expect(problemsOf({ ...VALID, PUBLISH_QUEUE_RATE_TIKTOK: value })).toEqual([
      { name: 'PUBLISH_QUEUE_RATE_TIKTOK', message: 'precisa ser um inteiro de 1 a 6000' },
    ]);
  });
});
