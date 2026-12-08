import type { Options } from 'pino-http';
import type { Env } from '../../config/env';
import { resolveRequestId } from '../http/request-id';

/**
 * Nunca vão para o log (FND-13.3). O corpo das requisições não é logado; `req.body` fica na
 * lista por garantia. `*.code` não entra de propósito: esconderia os códigos de erro
 * (ex.: VALIDATION_ERROR); o código TOTP só existe no corpo, que não é logado.
 */
const SENSITIVE_KEYS = [
  'password',
  'passwordHash',
  'token',
  'accessToken',
  'refreshToken',
  'challengeToken',
  'secret',
  'totpSecret',
  // `state` do OAuth: assinado e de uso único (CON-11.5).
  'state',
  'email',
];

export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'req.body',
  ...SENSITIVE_KEYS,
  ...SENSITIVE_KEYS.map((key) => `*.${key}`),
  ...SENSITIVE_KEYS.map((key) => `*.*.${key}`),
];

/** Rotas cuja query traz `code` e `state` do OAuth (CON-11.5): o `redact` não alcança a URL. */
const QUERYLESS_LOG = /^\/api\/v1\/oauth\//;

interface SerializedReq {
  url?: string;
  query?: unknown;
  [key: string]: unknown;
}

/** Recebe a requisição já serializada pelo pino-http e tira a query das rotas de OAuth. */
export function serializeRequest(req: SerializedReq): SerializedReq {
  if (typeof req.url !== 'string' || !QUERYLESS_LOG.test(req.url)) return req;
  return { ...req, url: req.url.split('?')[0], query: {} };
}

export function buildPinoHttpOptions(env: Pick<Env, 'NODE_ENV' | 'LOG_LEVEL'>): Options {
  return {
    level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
    transport:
      env.NODE_ENV === 'development' ? { target: 'pino-pretty', options: { colorize: true } } : undefined,
    genReqId: resolveRequestId,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    serializers: { req: serializeRequest },
  };
}
