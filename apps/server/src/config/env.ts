import { isIP } from 'node:net';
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

const emptyAsUnset = (value: unknown) => (value === '' ? undefined : value);

/** Credencial de app de rede social: sem ela o provedor fica "não configurado" (spec 01). */
const credential = z.preprocess(
  emptyAsUnset,
  z.string(required('um texto')).min(1, { error: 'não pode ficar vazia' }).optional(),
);

const metaConfigId = z.preprocess(
  emptyAsUnset,
  z.string().regex(/^\d+$/, { error: 'precisa ter só dígitos' }).optional(),
);

/** Concorrência de uma fila de publicação: inteiro de 1 a 50; vazio ou ausente = padrão. */
const publishConcurrency = (fallback: number) =>
  z.preprocess(
    emptyAsUnset,
    z.coerce
      .number(required('um inteiro de 1 a 50'))
      .int({ error: 'precisa ser um inteiro de 1 a 50' })
      .min(1, { error: 'precisa ser um inteiro de 1 a 50' })
      .max(50, { error: 'precisa ser um inteiro de 1 a 50' })
      .default(fallback),
  );

/** Limitador de uma fila de publicação: jobs por minuto no app inteiro, de 1 a 6000; vazio = padrão. */
const publishQueueRate = (fallback: number) =>
  z.preprocess(
    emptyAsUnset,
    z.coerce
      .number(required('um inteiro de 1 a 6000'))
      .int({ error: 'precisa ser um inteiro de 1 a 6000' })
      .min(1, { error: 'precisa ser um inteiro de 1 a 6000' })
      .max(6000, { error: 'precisa ser um inteiro de 1 a 6000' })
      .default(fallback),
  );

/** Configurações que só valem com o app da Meta. */
export const META_CONFIG_IDS = ['META_FACEBOOK_CONFIG_ID', 'META_INSTAGRAM_CONFIG_ID'] as const;

/** Cada app precisa do identificador e do segredo juntos. */
export const SOCIAL_CREDENTIAL_PAIRS = [
  ['META_APP_ID', 'META_APP_SECRET'],
  ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'],
  ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
] as const;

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
    emptyAsUnset,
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
  /**
   * Endereço público da API S3, só para assinar links de leitura que as redes baixam (AGE-07.6):
   * domínio do R2 ou do RustFS pelo Caddy em produção, túnel em dev. Vazio = sem publicar na Meta.
   */
  STORAGE_PUBLIC_ENDPOINT: z.preprocess(
    emptyAsUnset,
    urlWithProtocol(['https:', 'http:'], 'uma URL http(s)').optional(),
  ),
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
  /** Apps das redes (CON-NF2): em dev e testes, só apps de teste. */
  META_APP_ID: credential,
  META_APP_SECRET: credential,
  /** Versão da Graph API; vai para a URL, por isso o formato é fechado. */
  META_GRAPH_VERSION: z.preprocess(
    emptyAsUnset,
    z
      .string()
      .regex(/^v\d+\.\d+$/, { error: 'precisa ter o formato v00.0' })
      .optional(),
  ),
  /**
   * Configurações do Login do Facebook para Empresas, no mesmo app da Meta (ADR-019): Páginas e
   * Instagram vinculado, e Instagram sem Página (Unified Login). Vão para a URL: só dígitos.
   */
  META_FACEBOOK_CONFIG_ID: metaConfigId,
  META_INSTAGRAM_CONFIG_ID: metaConfigId,
  TIKTOK_CLIENT_KEY: credential,
  TIKTOK_CLIENT_SECRET: credential,
  GOOGLE_CLIENT_ID: credential,
  GOOGLE_CLIENT_SECRET: credential,
  /** Jobs simultâneos por fila de publicação, no worker (Regra 12 da spec 02, AGE-NF5). */
  PUBLISH_CONCURRENCY_INSTAGRAM: publishConcurrency(8),
  PUBLISH_CONCURRENCY_FACEBOOK: publishConcurrency(8),
  PUBLISH_CONCURRENCY_TIKTOK: publishConcurrency(4),
  PUBLISH_CONCURRENCY_YOUTUBE: publishConcurrency(2),
  PUBLISH_QUEUE_RATE_INSTAGRAM: publishQueueRate(600),
  PUBLISH_QUEUE_RATE_FACEBOOK: publishQueueRate(600),
  PUBLISH_QUEUE_RATE_TIKTOK: publishQueueRate(60),
  PUBLISH_QUEUE_RATE_YOUTUBE: publishQueueRate(20),
  /** Coletas simultâneas da fila `metrics` no worker (spec 04, seção 4.5). */
  METRICS_CONCURRENCY: publishConcurrency(4),
  /** Limitador da fila `metrics`: coletas por minuto no app inteiro (spec 04, seção 4.5). */
  METRICS_QUEUE_RATE: publishQueueRate(120),
  /**
   * Limitador da fila `history` (spec 15, HIS-05.5): jobs por minuto da importação do histórico e da
   * detecção diária, com concorrência 1. Cada job faz poucas chamadas (página de 5 posts, janela de
   * 10 dias), então 12 jobs/min ficam perto de 130 chamadas/min no pior caso.
   */
  HISTORY_QUEUE_RATE: publishQueueRate(12),
  /**
   * Logo da agência no relatório mensal em PDF (spec 07, decisão 2): caminho de um PNG ou JPEG no
   * contêiner. Vazio ou ausente = só o nome da agência em texto.
   */
  REPORT_LOGO_PATH: z.preprocess(
    emptyAsUnset,
    z.string(required('um caminho de arquivo')).min(1, { error: 'não pode ficar vazia' }).optional(),
  ),
  /**
   * `enviar_midia` do conector MCP (spec 14, MCP-03.0): IPs públicos recusados além dos privados,
   * separados por vírgula (o IP público da VPS, IPv4 e IPv6). Vazio = só a lista de privados.
   */
  MCP_BLOCKED_ADDRESSES: z.preprocess(
    (value) =>
      typeof value === 'string'
        ? value
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean)
        : value,
    z
      .array(z.string().refine((part) => isIP(part) !== 0, { error: 'precisa ser uma lista de IPs' }))
      .max(20, { error: 'aceita no máximo 20 endereços' })
      .default([]),
  ),
});

export const envSchema = envShape
  .refine((env) => env.JWT_SECRET !== env.HASH_SECRET, {
    path: ['JWT_SECRET'],
    error: 'precisa ser diferente do HASH_SECRET',
  })
  .refine((env) => ![env.HASH_SECRET, env.JWT_SECRET].includes(env.TOKEN_ENCRYPTION_KEY), {
    path: ['TOKEN_ENCRYPTION_KEY'],
    error: 'precisa ser diferente do HASH_SECRET e do JWT_SECRET',
  })
  .superRefine((env, ctx) => {
    for (const [id, secret] of SOCIAL_CREDENTIAL_PAIRS) {
      if (Boolean(env[id]) === Boolean(env[secret])) continue;
      const [missing, present] = env[id] ? [secret, id] : [id, secret];
      ctx.addIssue({ code: 'custom', path: [missing], message: `obrigatória junto com ${present}` });
    }
    const config = META_CONFIG_IDS.find((name) => env[name]);
    if (config && !env.META_APP_ID && !env.META_APP_SECRET) {
      ctx.addIssue({ code: 'custom', path: ['META_APP_ID'], message: `obrigatória junto com ${config}` });
    }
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
