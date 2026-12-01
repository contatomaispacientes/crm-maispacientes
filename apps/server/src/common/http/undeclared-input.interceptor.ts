import {
  BadRequestException,
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import type { Request } from 'express';

/**
 * O ZodValidationPipe valida o que o handler declara; isto recusa o resto (FND-08.1): query em rota
 * sem `@Query` e corpo em rota sem `@Body`. É um interceptor para rodar depois dos guards: sem
 * sessão, sem acesso à sub-conta ou sem permissão continuam respondendo 401, 404 e 403.
 */
@Injectable()
export class UndeclaredInputInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const declared = declaredInputs(context);
    const request = context.switchToHttp().getRequest<Request>();
    const details = [
      ...(declared.has(RouteParamtypes.QUERY) ? [] : unexpectedQuery(request)),
      ...(declared.has(RouteParamtypes.BODY) ? [] : unexpectedBody(request)),
    ];
    if (details.length > 0) {
      throw new BadRequestException({
        error: { code: 'VALIDATION_ERROR', message: 'Dados inválidos', details },
      });
    }
    return next.handle();
  }
}

/** As chaves do metadado são `<tipo>:<posição do argumento>`. */
function declaredInputs(context: ExecutionContext): Set<number> {
  const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, context.getClass(), context.getHandler().name) ??
    {}) as object;
  return new Set(Object.keys(args).map((key) => Number(key.split(':')[0])));
}

/** Como no pipe, os detalhes trazem o nome do campo, nunca o valor enviado. */
const refuse = (path: string) => ({ path, message: 'Esta rota não aceita este dado' });

const unexpectedQuery = ({ query }: Request) => Object.keys(query).map(refuse);

function unexpectedBody({ body, headers }: Request) {
  // Sem corpo lido: ou não veio nada, ou veio em um formato que a API não lê (só JSON).
  if (body === undefined) {
    const sent = Number(headers['content-length'] ?? 0) > 0 || headers['transfer-encoding'] !== undefined;
    return sent ? [refuse('')] : [];
  }
  if (Array.isArray(body)) return [refuse('')];
  return Object.keys(body as object).map(refuse);
}
