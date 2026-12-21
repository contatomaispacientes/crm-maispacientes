import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { ClsMiddleware } from 'nestjs-cls';
import { Logger } from 'nestjs-pino';
import { DomainExceptionFilter } from '../common/filters/domain-exception.filter';
import { formBody, jsonBody, mcpJsonBody } from '../common/http/json-body';
import { requestIdMiddleware } from '../common/http/request-id';
import type { Env } from '../config/env';
import { CLS_MIDDLEWARE_OPTIONS } from './core.module';
import { MCP_AUTH_UNPREFIXED_ROUTES, MCP_OAUTH_BASE } from '../modules/mcp-auth/mcp-oauth-urls';
import { MCP_PATH } from '../modules/mcp/mcp.controller';

export const API_PREFIX = 'api/v1';

/** Rotas fora de /api/v1, com o caminho exato (sem curinga). */
export const UNPREFIXED_ROUTES: readonly string[] = [MCP_PATH, ...MCP_AUTH_UNPREFIXED_ROUTES];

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
  // body-parser não lê de novo um corpo já lido, então este vem antes do geral de 1 MB. Só com
  // token do conector no cabeçalho; sem ele, vale o geral.
  app.use(`/${MCP_PATH}`, mcpJsonBody());
  app.use(jsonBody());
  // O `/token` e o `/revoke` do conector chegam em application/x-www-form-urlencoded (RFC 6749).
  app.use(`/${MCP_OAUTH_BASE}`, formBody());

  app.useGlobalFilters(new DomainExceptionFilter());
  // Spec 14: metadados OAuth em /.well-known e o servidor de autorização em /api/mcp-oauth.
  app.setGlobalPrefix(API_PREFIX, { exclude: [...UNPREFIXED_ROUTES] });
  // O ClsModule monta o contexto só sob o prefixo; sem ele os guards não têm onde gravar.
  app.use(
    UNPREFIXED_ROUTES.map((path) => `/${path}`),
    new ClsMiddleware(CLS_MIDDLEWARE_OPTIONS).use,
  );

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
