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
