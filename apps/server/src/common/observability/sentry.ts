import * as Sentry from '@sentry/node';
import type { ErrorEvent, EventHint } from '@sentry/node';
import { maskEmail } from '../../modules/audit/redact';

/**
 * Sentry opcional no server (FND-13.4): sem `SENTRY_DSN`, nada é iniciado nem enviado. Sem dados
 * pessoais (FND-13.3): o Sentry 11 coleta usuário, cookies, cabeçalhos, corpos e query por
 * padrão, então cada categoria é desligada e `scrubEvent` limpa o que sobrar (mensagens de erro).
 */
export const SENTRY_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
} as const;

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const BEARER = /\bBearer\s+[\w.~+/=-]+/gi;
const JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const KEY_VALUE = /\b(password|senha|token|secret|authorization|cookie)(["']?\s*[:=]\s*)(["']?)[^\s"',;]+/gi;

/** E-mail mascarado e tokens/segredos trocados por `[REDACTED]` em um texto livre. */
export function scrubText(text: string): string {
  return text
    .replace(EMAIL, maskEmail)
    .replace(BEARER, 'Bearer [REDACTED]')
    .replace(JWT, '[REDACTED]')
    .replace(KEY_VALUE, (_m, key: string, sep: string, quote: string) => `${key}${sep}${quote}[REDACTED]`);
}

/** `beforeSend`: remove requisição, usuário e migalhas e limpa as mensagens dos erros. */
export function scrubEvent<T extends ErrorEvent>(event: T, _hint?: EventHint): T {
  delete event.request;
  delete event.user;
  delete event.breadcrumbs;
  delete event.server_name;
  delete event.extra;
  if (event.message) event.message = scrubText(event.message);
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = scrubText(exception.value);
    // Valores de variáveis locais dos frames podem ser dados de cliente.
    for (const frame of exception.stacktrace?.frames ?? []) delete frame.vars;
  }
  return event;
}

type InitOptions = NonNullable<Parameters<typeof Sentry.init>[0]>;

export interface SentryEnv {
  SENTRY_DSN?: string | undefined;
  NODE_ENV: string;
}

/** Devolve `true` quando o Sentry foi ligado. `transport` existe para os testes. */
export function initSentry(env: SentryEnv, transport?: InitOptions['transport']): boolean {
  if (!env.SENTRY_DSN) return false;
  Sentry.init({
    dsn: env.SENTRY_DSN,
    environment: env.NODE_ENV,
    dataCollection: { ...SENTRY_DATA_COLLECTION, httpBodies: [] },
    beforeSend: scrubEvent,
    ...(transport ? { transport } : {}),
    // Erros não tratados (uncaughtException e unhandledRejection) entram pelas integrações padrão.
  });
  return true;
}

/** Envia um erro inesperado; sem Sentry iniciado, não faz nada. */
export function captureServerError(error: unknown): void {
  if (!Sentry.getClient()) return;
  Sentry.captureException(error);
}

export const flushSentry = (timeoutMs = 2000) => Sentry.flush(timeoutMs);
export const closeSentry = () => Sentry.close();
