import { type INestApplication, type Type, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { IS_PUBLIC_METADATA } from '../src/common/auth/public.decorator';

export interface RegisteredRoute {
  method: string;
  /** Caminho sem o prefixo /api/v1, com os parâmetros como `:nome`. */
  path: string;
  isPublic: boolean;
  /** O que o handler declara receber do cliente. */
  inputs: Array<'param' | 'query' | 'body'>;
}

const INPUTS = [
  ['param', RouteParamtypes.PARAM],
  ['query', RouteParamtypes.QUERY],
  ['body', RouteParamtypes.BODY],
] as const;

/** As chaves do metadado são `<tipo>:<posição do argumento>`. */
function inputsOf(controller: Type, handler: string): RegisteredRoute['inputs'] {
  const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, handler) ?? {}) as object;
  const types = Object.keys(args).map((key) => Number(key.split(':')[0]));
  return INPUTS.filter(([, type]) => types.includes(type)).map(([name]) => name);
}

const join = (...parts: string[]) =>
  `/${parts
    .flatMap((part) => part.split('/'))
    .filter(Boolean)
    .join('/')}`;

/** Todas as rotas HTTP registradas no Nest, lidas dos metadados dos controllers. */
export function listRoutes(app: INestApplication): RegisteredRoute[] {
  const reflector = new Reflector();
  const routes: RegisteredRoute[] = [];
  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const controller = wrapper.metatype as Type;
      const base = Reflect.getMetadata(PATH_METADATA, controller) as string;
      const prototype = controller.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(prototype)) {
        const handler = prototype[name];
        if (typeof handler !== 'function') continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
        if (method === undefined) continue;
        routes.push({
          method: RequestMethod[method]!,
          path: join(base, Reflect.getMetadata(PATH_METADATA, handler) as string),
          isPublic: !!reflector.getAllAndOverride<boolean>(IS_PUBLIC_METADATA, [handler, controller]),
          inputs: inputsOf(controller, name),
        });
      }
    }
  }
  return routes;
}
