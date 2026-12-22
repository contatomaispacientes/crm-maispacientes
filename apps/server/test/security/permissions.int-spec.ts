/**
 * FND-05.6 e FND-05.7: cada permissão, numa rota representativa, contra cada papel. Um controller
 * só de teste tem uma por permissão, com os guards reais. As rotas dele não têm `:locationId`,
 * então o papel na sub-conta, que nas rotas de verdade vem do LocationGuard, vem de um guard falso.
 */
import { randomUUID } from 'node:crypto';
import { type LocationRole, type Permission, PERMISSIONS } from '@crmsociais/shared';
import {
  type CanActivate,
  Controller,
  type ExecutionContext,
  Get,
  type INestApplication,
  Injectable,
  Module,
  Param,
} from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { ApiModule } from '../../src/app/api.module';
import { configureApi } from '../../src/app/configure-api';
import { Requires } from '../../src/common/auth/requires.decorator';
import { tenantContext } from '../../src/common/tenant/tenant-context';
import { parseEnv } from '../../src/config/env';
import { REDIS, whenRedisReady } from '../../src/infra/redis/redis.module';
import { TEST_JWT_SECRET, testEnv } from '../test-api';

@Injectable()
class FakeLocationGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<{ headers: Record<string, string> }>();
    const role = req.headers['x-test-location-role'] as LocationRole | undefined;
    if (role) tenantContext.set({ locationRole: role });
    return true;
  }
}

@Module({ providers: [{ provide: APP_GUARD, useClass: FakeLocationGuard }] })
class FakeLocationModule {}

@Controller('perm-test')
class PermissionTestController {
  @Get('LOCATIONS_MANAGE') @Requires('LOCATIONS_MANAGE') a() {
    return { ok: true };
  }
  @Get('USERS_MANAGE') @Requires('USERS_MANAGE') b() {
    return { ok: true };
  }
  @Get('USERS_MANAGE_OWNERS') @Requires('USERS_MANAGE_OWNERS') c() {
    return { ok: true };
  }
  @Get('USERS_RESET_TOTP') @Requires('USERS_RESET_TOTP') d() {
    return { ok: true };
  }
  @Get('AUDIT_VIEW') @Requires('AUDIT_VIEW') e() {
    return { ok: true };
  }
  @Get('LOCATION_VIEW') @Requires('LOCATION_VIEW') f() {
    return { ok: true };
  }
  @Get('MEDIA_VIEW') @Requires('MEDIA_VIEW') g() {
    return { ok: true };
  }
  @Get('MEDIA_UPLOAD') @Requires('MEDIA_UPLOAD') h() {
    return { ok: true };
  }
  @Get('MEDIA_DELETE') @Requires('MEDIA_DELETE') i() {
    return { ok: true };
  }
  @Get('SOCIAL_ACCOUNTS_VIEW') @Requires('SOCIAL_ACCOUNTS_VIEW') j() {
    return { ok: true };
  }
  @Get('SOCIAL_ACCOUNTS_MANAGE') @Requires('SOCIAL_ACCOUNTS_MANAGE') k() {
    return { ok: true };
  }
  @Get('POSTS_VIEW') @Requires('POSTS_VIEW') l() {
    return { ok: true };
  }
  @Get('POSTS_EDIT') @Requires('POSTS_EDIT') m() {
    return { ok: true };
  }
  @Get('POSTS_PUBLISH') @Requires('POSTS_PUBLISH') n() {
    return { ok: true };
  }
  @Get('METRICS_VIEW') @Requires('METRICS_VIEW') o() {
    return { ok: true };
  }
  @Get('REPORTS_MANAGE') @Requires('REPORTS_MANAGE') p() {
    return { ok: true };
  }
  @Get('HISTORY_IMPORT') @Requires('HISTORY_IMPORT') q() {
    return { ok: true };
  }
  @Get('free/:id')
  free(@Param('id') id: string) {
    return { id };
  }
}

@Module({ imports: [FakeLocationModule, ApiModule], controllers: [PermissionTestController] })
class PermissionTestModule {}

const SUBJECTS = {
  OWNER: { agencyRole: 'OWNER' },
  ADMIN: { agencyRole: 'ADMIN' },
  MANAGER: { agencyRole: 'MEMBER', locationRole: 'MANAGER' },
  EDITOR: { agencyRole: 'MEMBER', locationRole: 'EDITOR' },
  VIEWER: { agencyRole: 'MEMBER', locationRole: 'VIEWER' },
  'MEMBER sem vínculo': { agencyRole: 'MEMBER' },
} as const;
type Subject = keyof typeof SUBJECTS;

/** A tabela do design (seção Permissões), copiada à mão de propósito. */
const ALL: Subject[] = ['OWNER', 'ADMIN', 'MANAGER', 'EDITOR', 'VIEWER'];
const EXPECTED: Record<Permission, Subject[]> = {
  LOCATIONS_MANAGE: ['OWNER', 'ADMIN'],
  USERS_MANAGE: ['OWNER', 'ADMIN'],
  USERS_MANAGE_OWNERS: ['OWNER'],
  USERS_RESET_TOTP: ['OWNER'],
  AUDIT_VIEW: ['OWNER', 'ADMIN'],
  LOCATION_VIEW: ALL,
  MEDIA_VIEW: ALL,
  MEDIA_UPLOAD: ['OWNER', 'ADMIN', 'MANAGER', 'EDITOR'],
  MEDIA_DELETE: ['OWNER', 'ADMIN', 'MANAGER', 'EDITOR'],
  // Spec 01 (CON-04.5).
  SOCIAL_ACCOUNTS_VIEW: ALL,
  SOCIAL_ACCOUNTS_MANAGE: ['OWNER', 'ADMIN', 'MANAGER'],
  // Spec 02 (AGE-03.5).
  POSTS_VIEW: ALL,
  POSTS_EDIT: ['OWNER', 'ADMIN', 'MANAGER', 'EDITOR'],
  POSTS_PUBLISH: ['OWNER', 'ADMIN', 'MANAGER'],
  // Spec 04 (MET-08.1).
  METRICS_VIEW: ALL,
  // Spec 07 (REL-05.1).
  REPORTS_MANAGE: ['OWNER', 'ADMIN', 'MANAGER'],
  // Spec 15 (HIS-01.7).
  HISTORY_IMPORT: ['OWNER', 'ADMIN', 'MANAGER'],
};

const cases = (Object.keys(EXPECTED) as Permission[]).flatMap((permission) =>
  (Object.keys(SUBJECTS) as Subject[]).map((subject) => ({
    permission,
    subject,
    allowed: EXPECTED[permission].includes(subject),
  })),
);

let app: INestApplication;
let redis: Redis;

function call(path: string, subject: Subject) {
  const { agencyRole, locationRole } = SUBJECTS[subject] as { agencyRole: string; locationRole?: string };
  const token = new JwtService().sign(
    { sub: randomUUID(), agencyId: randomUUID(), agencyRole, scope: 'full' },
    { secret: TEST_JWT_SECRET, expiresIn: 900 },
  );
  const req = request(app.getHttpServer())
    .get(`/api/v1/perm-test/${path}`)
    .set('Authorization', `Bearer ${token}`);
  return locationRole ? req.set('x-test-location-role', locationRole) : req;
}

beforeAll(async () => {
  const vars = testEnv();
  Object.assign(process.env, vars);
  app = await NestFactory.create(PermissionTestModule, { bufferLogs: true, bodyParser: false });
  configureApi(app, parseEnv(vars));
  await app.init();
  await whenRedisReady(app.get(REDIS));
  redis = new Redis(inject('redisUrl'));
});

beforeEach(async () => {
  await redis.flushdb();
});

afterAll(async () => {
  await app.close();
  await redis.flushdb();
  redis.disconnect();
});

describe('[FND-05.6][FND-05.7] PermissionsGuard', () => {
  it('[FND-05.6] toda permissão da matriz tem uma rota representativa neste teste', () => {
    const covered = Object.getOwnPropertyNames(PermissionTestController.prototype).flatMap((name) => {
      const handler = (PermissionTestController.prototype as unknown as Record<string, object>)[name]!;
      const permission = Reflect.getMetadata('crm:permission', handler) as string | undefined;
      return permission ? [permission] : [];
    });
    expect(covered.sort()).toEqual(Object.keys(PERMISSIONS).sort());
    expect(Object.keys(EXPECTED).sort()).toEqual(Object.keys(PERMISSIONS).sort());
  });

  it.each(cases.filter((c) => c.allowed))(
    '[FND-05.6] $subject pode $permission',
    async ({ permission, subject }) => {
      expect((await call(permission, subject)).status).toBe(200);
    },
  );

  it.each(cases.filter((c) => !c.allowed))(
    '[FND-05.7] $subject sem $permission → 403 FORBIDDEN',
    async ({ permission, subject }) => {
      const res = await call(permission, subject);
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: { code: 'FORBIDDEN', message: 'Sem permissão para esta ação' } });
    },
  );

  it('[FND-05.6] rota sem @Requires só pede sessão', async () => {
    expect((await call(`free/${randomUUID()}`, 'MEMBER sem vínculo')).status).toBe(200);
  });

  it('[FND-05.7] sem token continua 401, não 403', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/perm-test/AUDIT_VIEW');
    expect(res.status).toBe(401);
  });
});
