import { MCP_TOKEN_PREFIX } from '@crmsociais/shared';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import { DEFAULT_ERRORS } from '../filters/domain-exception.filter';

/** Corpo JSON máximo da API (FND-07.5). O upload de mídia vai direto ao storage, não passa aqui. */
export const JSON_BODY_LIMIT = '1mb';
/** `POST /api/mcp` (spec 14): 8 MB de mídia em base64 cabem com folga; a borda corta em 12 MB. */
export const MCP_JSON_BODY_LIMIT = '12mb';

/**
 * Parser JSON com o limite e erros no formato da API. O body-parser roda antes do roteamento
 * do Nest, então os erros dele não passam pelo DomainExceptionFilter: são tratados aqui.
 */
export function jsonBody(limit: string = JSON_BODY_LIMIT) {
  const parse = express.json({ limit });
  return (req: Request, res: Response, next: NextFunction) =>
    parse(req, res, (error?: unknown) => {
      if (!error) return next();
      const status = (error as { status?: number }).status;
      if (status === 413) {
        res.status(413).json({ error: DEFAULT_ERRORS[413] });
        return;
      }
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'JSON inválido' } });
    });
}

/**
 * `POST /api/mcp`: o corpo grande (mídia em base64) só para quem traz um token de acesso do
 * conector; sem ele, segue o parser geral de 1 MB (o 401 vem depois, do `McpTokenGuard`). Assim
 * ninguém sem token faz a api ler 12 MB por pedido antes do rate limit (MCP-05.3).
 */
export function mcpJsonBody() {
  const large = jsonBody(MCP_JSON_BODY_LIMIT);
  const prefix = `Bearer ${MCP_TOKEN_PREFIX.ACCESS}`;
  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (typeof header === 'string' && header.startsWith(prefix)) return large(req, res, next);
    next();
  };
}

/** Limite do corpo form-urlencoded (só as rotas OAuth do conector). */
export const FORM_BODY_LIMIT = '16kb';

/**
 * Parser `application/x-www-form-urlencoded` para o `/token` e o `/revoke` do conector (spec 14).
 * `extended: false`: chave repetida vira lista (e o schema recusa), sem objetos aninhados.
 */
export function formBody(limit: string = FORM_BODY_LIMIT) {
  const parse = express.urlencoded({ extended: false, limit, parameterLimit: 50 });
  return (req: Request, res: Response, next: NextFunction) =>
    parse(req, res, (error?: unknown) => {
      if (!error) return next();
      const status = (error as { status?: number }).status === 413 ? 413 : 400;
      res.status(status).json({ error: 'invalid_request', error_description: 'Corpo inválido' });
    });
}
