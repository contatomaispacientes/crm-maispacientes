/**
 * `fetch` dos adapters (CON-NF2). Nunca loga URL, corpo ou cabeçalhos, e os erros não carregam
 * a exceção original: todos podem trazer `code` ou token (CON-11.5).
 */
import { createHmac } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { SocialAuthProvider } from '@crmsociais/shared';
import { ProviderTemporaryError, type ProviderTemporaryKind } from './social-provider';

export const SOCIAL_TIMEOUT_MS = 10_000;

export interface SocialRequest {
  provider: SocialAuthProvider;
  /** Nome fixo da chamada, para o log (ex.: `exchange_code`). */
  operation: string;
  url: string | URL;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  /** Corpo `application/x-www-form-urlencoded`. */
  form?: Record<string, string>;
  /** Corpo `application/json` (TikTok). */
  json?: unknown;
  /** Corpo binário (upload em partes); o `Content-Type` vem em `headers`. */
  bytes?: Uint8Array;
  /** A resposta de sucesso não é JSON (upload em partes): o corpo é ignorado. */
  ignoreBody?: boolean;
  /** Inteiros acima de 2^53 voltam como texto (TikTok manda o id do vídeo como número). */
  keepLargeIntegers?: boolean;
  /**
   * Upload resumível do Google: `308 Resume Incomplete` é resposta, não redirecionamento. Volta
   * como `ok: false` (com os cabeçalhos) e nunca é seguido.
   */
  resumable?: boolean;
  timeoutMs?: number;
  /** Redes que avisam o limite de uso no corpo, e não com 429 (Meta, TikTok, Google). */
  isRateLimit?: (response: SocialResponse) => boolean;
}

/** 4xx volta para o adapter classificar o erro de autorização. */
export interface SocialResponse {
  status: number;
  ok: boolean;
  body: unknown;
  /** Lidos só pelo adapter (`Location`, `Range` do upload resumível); nunca vão a log. */
  headers?: Headers;
}

const logger = new Logger('SocialHttp');

export async function socialRequest(request: SocialRequest): Promise<SocialResponse> {
  const { provider, operation, method = 'GET' } = request;
  const startedAt = Date.now();
  const fail = (kind: ProviderTemporaryKind, status?: number) => {
    logger.warn({
      msg: 'social_request_failed',
      provider,
      operation,
      kind,
      status,
      ms: Date.now() - startedAt,
    });
    return new ProviderTemporaryError(kind);
  };

  let status: number;
  let text: string;
  let headers: Headers;
  try {
    const response = await fetch(request.url, {
      method,
      headers:
        request.json === undefined
          ? request.headers
          : { 'Content-Type': 'application/json; charset=UTF-8', ...request.headers },
      body: requestBody(request),
      // Um redirecionamento levaria o token junto para outro endereço.
      redirect: request.resumable ? 'manual' : 'error',
      signal: AbortSignal.timeout(request.timeoutMs ?? SOCIAL_TIMEOUT_MS),
    });
    status = response.status;
    headers = response.headers;
    text = await response.text();
  } catch (error) {
    throw fail((error as Error | undefined)?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK');
  }

  if (status === 429) throw fail('RATE_LIMITED', status);
  if (status >= 500) throw fail('SERVER_ERROR', status);

  const ok = status >= 200 && status < 300;
  let body: unknown = null;
  if (text !== '' && !(ok && request.ignoreBody)) {
    try {
      body = request.keepLargeIntegers ? JSON.parse(text, keepLargeIntegers) : JSON.parse(text);
    } catch {
      if (ok) throw fail('BAD_RESPONSE', status);
    }
  }

  // Com `manual`, outro 3xx (um redirecionamento de verdade) não é seguido nem aceito.
  if (request.resumable && status >= 300 && status < 400 && status !== 308)
    throw fail('BAD_RESPONSE', status);

  const result = { status, ok, body, headers };
  if (request.isRateLimit?.(result)) throw fail('RATE_LIMITED', status);
  logger.debug({ msg: 'social_request', provider, operation, status, ms: Date.now() - startedAt });
  return result;
}

/**
 * Inteiros acima de 2^53 (o TikTok devolve ids de vídeo como número) voltam como o texto original,
 * sem perder dígitos. Usa o acesso ao texto-fonte do `JSON.parse` (Node 22+).
 */
function keepLargeIntegers(_key: string, value: unknown, context?: { source?: string }): unknown {
  if (
    typeof value === 'number' &&
    !Number.isSafeInteger(value) &&
    context?.source &&
    /^-?\d+$/.test(context.source)
  ) {
    return context.source;
  }
  return value;
}

function requestBody(request: SocialRequest): URLSearchParams | string | Uint8Array | undefined {
  if (request.form) return new URLSearchParams(request.form);
  if (request.json !== undefined) return JSON.stringify(request.json);
  return request.bytes;
}

/** Prova de posse do segredo do app exigida pela Meta em chamadas com token de usuário ou Página. */
export const appSecretProof = (accessToken: string, appSecret: string) =>
  createHmac('sha256', appSecret).update(accessToken).digest('hex');
