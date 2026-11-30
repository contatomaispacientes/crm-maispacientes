import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import { DEFAULT_ERRORS } from '../filters/domain-exception.filter';

/** Corpo JSON máximo da API (FND-07.5). O upload de mídia vai direto ao storage, não passa aqui. */
export const JSON_BODY_LIMIT = '1mb';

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
