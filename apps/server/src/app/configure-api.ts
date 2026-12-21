import { type INestApplication, RequestMethod } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { ClsMiddleware } from 'nestjs-cls';
import { Logger } from 'nestjs-pino';
import { DomainExceptionFilter } from '../common/filters/domain-exception.filter';
import { jsonBody, MCP_JSON_BODY_LIMIT } from '../common/http/json-body';
import { requestIdMiddleware } from '../common/http/request-id';
import type { Env } from '../config/env';
import { MCP_PATH } from '../modules/mcp/mcp.controller';
import { CLS_MIDDLEWARE_OPTIONS } from './core.module';

export const API_PREFIX = 'api/v1';

/** Tudo o que a api precisa antes de `init()`. Usado pelo main.api e pelos testes de integração. */
export function configureApi(app: INestApplication, env: Env) {
  const express = app as NestExpressApplication;
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();

  // IP real só de proxies em rede local/privada (Caddy de borda na rede Docker, ADR-010).
  express.set('trust proxy', 'loopback, uniquelocal');

  // Ordem importa: id da requisição primeiro, depois cabeçalhos de segurança e o corpo limitado.
  app.use(requestIdMiddleware);
  app.use(helmet());
  // Lista (e não texto): o cabeçalho só sai quando a origem bate; outra origem não recebe nada.
  app.enableCors({ origin: [env.APP_URL], credentials: true });
  // Conector MCP (spec 14): o `enviar_midia` traz até 8 MB em base64 (≈ 11 MB de JSON). O
  // body-parser não lê de novo um corpo já lido, então este vem antes do geral de 1 MB.
  app.use(`/${MCP_PATH}`, jsonBody(MCP_JSON_BODY_LIMIT));
  // O ClsModule monta o contexto só debaixo do prefixo global (`/`, que o Nest não trata como
  // curinga, não alcança as rotas excluídas): o conector recebe o mesmo middleware aqui.
  app.use(`/${MCP_PATH}`, new ClsMiddleware(CLS_MIDDLEWARE_OPTIONS).use);
  app.use(jsonBody());

  app.useGlobalFilters(new DomainExceptionFilter());
  // `/api/mcp` fica fora de `/api/v1` (seção 3.1 da spec 14).
  app.setGlobalPrefix(API_PREFIX, { exclude: [{ path: MCP_PATH, method: RequestMethod.ALL }] });

  // FND-13.2: documentação só fora de produção.
  if (env.NODE_ENV !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('crmsociais API')
      .setVersion('0.1.0')
      .addBearerAuth()
      .build();
    SwaggerModule.setup(`${API_PREFIX.split('/')[0]}/docs`, app, SwaggerModule.createDocument(app, config));
  }
}
