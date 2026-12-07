/**
 * Aplicação só de teste (tarefa 7): a api real mais um controller com uma rota por limite.
 * O guard falso faz o papel do AuthIdentityGuard: é registrado antes do RateLimitGuard e grava
 * no contexto o usuário que o teste escolher, sem precisar de token.
 */
import {
  Body,
  type CanActivate,
  Controller,
  type ExecutionContext,
  Get,
  type INestApplication,
  Injectable,
  Module,
  Post,
} from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { ApiModule } from '../src/app/api.module';
import { configureApi } from '../src/app/configure-api';
import { Public } from '../src/common/auth/public.decorator';
import { tenantContext } from '../src/common/tenant/tenant-context';
import { LocationGuard } from '../src/common/tenant/location.guard';
import { RateLimit } from '../src/common/throttling/rate-limit.decorator';
import { parseEnv } from '../src/config/env';
import { REDIS, whenRedisReady } from '../src/infra/redis/redis.module';
import { testEnv } from './test-api';

@Injectable()
class FakeAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<{ headers: Record<string, string> }>();
    const userId = request.headers['x-test-user'];
    if (userId) tenantContext.set({ userId });
    return true;
  }
}

@Module({ providers: [{ provide: APP_GUARD, useClass: FakeAuthGuard }] })
class FakeAuthModule {}

// As rotas que recebem corpo declaram `@Body`, como as reais: sem isso a api o recusaria (FND-08.1).
@Public()
@Controller('rl-test')
class ThrottleTestController {
  @Get('open')
  open() {
    return { ok: true };
  }

  @Post('login')
  @RateLimit('auth')
  login(@Body() _body: unknown) {
    return { ok: true };
  }

  @Post('invite')
  @RateLimit('invite')
  invite(@Body() _body: unknown) {
    return { ok: true };
  }

  @Get('oauth')
  @RateLimit('oauth')
  oauth() {
    return { ok: true };
  }

  @Post('connect-invite')
  @RateLimit('connect_invite')
  connectInvite(@Body() _body: unknown) {
    return { ok: true };
  }

  // Como o início do fluxo pelo convite: dois limites específicos na mesma rota.
  @Post('connect-invite/oauth')
  @RateLimit('connect_invite', 'oauth')
  connectInviteOauth(@Body() _body: unknown) {
    return { ok: true };
  }

  @Post('locations/:locationId/upload')
  @RateLimit('upload')
  upload() {
    return { ok: true };
  }
}

@Module({ imports: [FakeAuthModule, ApiModule], controllers: [ThrottleTestController] })
class ThrottleTestModule {}

// A rota de upload daqui só existe para o rastreador ter um `:locationId`: não há sub-conta nem
// sessão de verdade. O LocationGuard é dispensado só neste controller; o resto segue com ele.
const checkLocation = LocationGuard.prototype.canActivate;
LocationGuard.prototype.canActivate = function (this: LocationGuard, context: ExecutionContext) {
  if (context.getClass() === ThrottleTestController) return Promise.resolve(true);
  return checkLocation.call(this, context);
};

export async function createThrottleApp(overrides: Record<string, string> = {}): Promise<INestApplication> {
  const vars = testEnv(overrides);
  Object.assign(process.env, vars);
  const app = await NestFactory.create(ThrottleTestModule, { bufferLogs: true, bodyParser: false });
  configureApi(app, parseEnv(vars));
  await app.init();
  await whenRedisReady(app.get(REDIS));
  return app;
}
