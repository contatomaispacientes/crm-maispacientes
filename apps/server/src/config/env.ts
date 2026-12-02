import { z } from '@crmsociais/shared';

/** Mensagem curta e sem o valor recebido: o valor pode ser um segredo (FND-01.4). */
const required = (what: string) => ({
  error: (issue: { input?: unknown }) => (issue.input === undefined ? 'obrigatória' : `precisa ser ${what}`),
});

const urlWithProtocol = (protocols: string[], what: string) =>
  z.string(required(what)).refine(
    (value) => {
      try {
        return protocols.includes(new URL(value).protocol);
      } catch {
        return false;
      }
    },
    { error: `precisa ser ${what}` },
  );

const envShape = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'], required('development, test ou production'))
    .default('development'),
  PORT: z.coerce.number(required('uma porta (1-65535)')).int().min(1).max(65535).default(3000),
  APP_URL: urlWithProtocol(['http:', 'https:'], 'uma URL http(s)').default('http://localhost:5173'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'], required('um nível do pino'))
    .default('info'),
  /** Sentry (FND-13.4): vazio ou ausente = desligado. */
  SENTRY_DSN: z.preprocess(
    (value) => (value === '' ? undefined : value),
    urlWithProtocol(['https:', 'http:'], 'uma URL do Sentry').optional(),
  ),
  /** crm_app: api e worker, sujeito ao RLS (ADR-002). */
  DATABASE_URL: urlWithProtocol(['postgresql:', 'postgres:'], 'uma URL postgresql://'),
  /** crm_system: scheduler e health, BYPASSRLS e só leitura (ADR-002). */
  DATABASE_SYSTEM_URL: urlWithProtocol(['postgresql:', 'postgres:'], 'uma URL postgresql://'),
  REDIS_URL: urlWithProtocol(['redis:', 'rediss:'], 'uma URL redis:// ou rediss://'),
  /** Envio de e-mail pelo worker: SMTP da Hostinger em produção, Mailpit em dev. */
  SMTP_URL: urlWithProtocol(['smtp:', 'smtps:'], 'uma URL smtp:// ou smtps://'),
  /** Remetente: `Nome <endereco@dominio>` ou só o endereço. */
  MAIL_FROM: z.string(required('um remetente')).regex(/^[^\r\n]*[^\s@<>]+@[^\s@<>]+>?$/, {
    error: 'precisa ser um endereço de e-mail, com ou sem nome',
  }),
  /** API S3: Cloudflare R2 em produção, RustFS em dev e testes (ADR-006, ADR-013). */
  S3_ENDPOINT: urlWithProtocol(['http:', 'https:'], 'uma URL http(s)'),
  /** O R2 usa `auto`. */
  S3_REGION: z.string(required('um texto')).min(1, { error: 'não pode ficar vazia' }).default('auto'),
  S3_ACCESS_KEY: z.string(required('um texto')).min(1, { error: 'não pode ficar vazia' }),
  S3_SECRET_KEY: z.string(required('um texto')).min(1, { error: 'não pode ficar vazia' }),
  S3_BUCKET_MEDIA: z.string(required('um texto')).min(3, { error: 'precisa ter 3 caracteres ou mais' }),
  /** Base das URLs públicas do bucket de mídia (FND-09.6). */
  MEDIA_PUBLIC_URL: urlWithProtocol(['http:', 'https:'], 'uma URL http(s)'),
  /** Só para HMAC (rastreadores do rate limit); nunca o mesmo valor de outra chave. */
  HASH_SECRET: z.string(required('um texto')).min(32, { error: 'precisa ter 32 caracteres ou mais' }),
  /** Assina o access token (FND-02.1). */
  JWT_SECRET: z.string(required('um texto')).min(32, { error: 'precisa ter 32 caracteres ou mais' }),
  /** Cifra os segredos guardados no banco (TOTP e, depois, tokens OAuth), FND-NF3. */
  TOKEN_ENCRYPTION_KEY: z
    .string(required('um texto'))
    .regex(/^[0-9a-fA-F]{64}$/, { error: 'deve ter 64 caracteres hex' }),
});

export const envSchema = envShape
  .refine((env) => env.JWT_SECRET !== env.HASH_SECRET, {
    path: ['JWT_SECRET'],
    error: 'precisa ser diferente do HASH_SECRET',
  })
  .refine((env) => ![env.HASH_SECRET, env.JWT_SECRET].includes(env.TOKEN_ENCRYPTION_KEY), {
    path: ['TOKEN_ENCRYPTION_KEY'],
    error: 'precisa ser diferente do HASH_SECRET e do JWT_SECRET',
  });

export type Env = z.infer<typeof envSchema>;

export interface EnvProblem {
  name: string;
  message: string;
}

export class EnvValidationError extends Error {
  constructor(public readonly problems: EnvProblem[]) {
    super(
      ['Variáveis de ambiente inválidas:', ...problems.map((p) => `  - ${p.name}: ${p.message}`)].join('\n'),
    );
    this.name = 'EnvValidationError';
  }
}

export function parseEnv(raw: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(raw);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => ({
    name: issue.path.map(String).join('.') || '(raiz)',
    message: issue.message,
  }));
  throw new EnvValidationError(problems);
}

interface ExitHooks {
  exit: (code: number) => never;
  write: (text: string) => void;
}

/**
 * Valida o ambiente antes de subir qualquer processo (api, worker, scheduler). Com problema,
 * lista só os nomes das variáveis e encerra com código 1 (FND-01.4).
 */
export function loadEnvOrExit(
  raw: Record<string, string | undefined> = process.env,
  hooks: ExitHooks = {
    exit: (code) => process.exit(code),
    write: (text) => process.stderr.write(text),
  },
): Env {
  try {
    return parseEnv(raw);
  } catch (error) {
    if (!(error instanceof EnvValidationError)) throw error;
    hooks.write(`${error.message}\n`);
    return hooks.exit(1);
  }
}
