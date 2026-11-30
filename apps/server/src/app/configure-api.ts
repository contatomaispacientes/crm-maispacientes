import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { DomainExceptionFilter } from '../common/filters/domain-exception.filter';
import { jsonBody } from '../common/http/json-body';
import { requestIdMiddleware } from '../common/http/request-id';
import type { Env } from '../config/env';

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
  app.use(jsonBody());

  app.useGlobalFilters(new DomainExceptionFilter());
  app.setGlobalPrefix(API_PREFIX);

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
