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
  method?: 'GET' | 'POST' | 'DELETE';
  headers?: Record<string, string>;
  /** Corpo `application/x-www-form-urlencoded`. */
  form?: Record<string, string>;
  timeoutMs?: number;
  /** Redes que avisam o limite de uso no corpo, e não com 429 (Meta, TikTok, Google). */
  isRateLimit?: (response: SocialResponse) => boolean;
}

/** 4xx volta para o adapter classificar o erro de autorização. */
export interface SocialResponse {
  status: number;
  ok: boolean;
  body: unknown;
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
  try {
    const response = await fetch(request.url, {
      method,
      headers: request.headers,
      body: request.form ? new URLSearchParams(request.form) : undefined,
      // Um redirecionamento levaria o token junto para outro endereço.
      redirect: 'error',
      signal: AbortSignal.timeout(request.timeoutMs ?? SOCIAL_TIMEOUT_MS),
    });
    status = response.status;
    text = await response.text();
  } catch (error) {
    throw fail((error as Error | undefined)?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK');
  }

  if (status === 429) throw fail('RATE_LIMITED', status);
  if (status >= 500) throw fail('SERVER_ERROR', status);

  const ok = status >= 200 && status < 300;
  let body: unknown = null;
  if (text !== '') {
    try {
      body = JSON.parse(text);
    } catch {
      if (ok) throw fail('BAD_RESPONSE', status);
    }
  }

  const result = { status, ok, body };
  if (request.isRateLimit?.(result)) throw fail('RATE_LIMITED', status);
  logger.debug({ msg: 'social_request', provider, operation, status, ms: Date.now() - startedAt });
  return result;
}

/** Prova de posse do segredo do app exigida pela Meta em chamadas com token de usuário ou Página. */
export const appSecretProof = (accessToken: string, appSecret: string) =>
  createHmac('sha256', appSecret).update(accessToken).digest('hex');
