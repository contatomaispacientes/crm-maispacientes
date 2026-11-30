import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

/** Aceita o x-request-id de quem chama só se for seguro (sem espaços, aspas ou quebra de linha). */
const SAFE_REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

type WithId = IncomingMessage & { id?: string | number };

/**
 * Um id por requisição, o mesmo no log (pino-http), no contexto (nestjs-cls) e no
 * cabeçalho de resposta `x-request-id` (FND-13.3).
 */
export function resolveRequestId(req: IncomingMessage, res: ServerResponse): string {
  const withId = req as WithId;
  if (typeof withId.id === 'string') return withId.id;
  const incoming = req.headers['x-request-id'];
  const id = typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
  withId.id = id;
  res.setHeader('x-request-id', id);
  return id;
}

/** Middleware Express registrado antes de tudo, para o id existir desde o início da requisição. */
export function requestIdMiddleware(req: IncomingMessage, res: ServerResponse, next: () => void) {
  resolveRequestId(req, res);
  next();
}
