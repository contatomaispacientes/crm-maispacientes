import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer } from '@testcontainers/redis';
import { GenericContainer, Network, Wait } from 'testcontainers';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    /** crm_app: o que a api e o worker usam (sujeito ao RLS). */
    databaseUrl: string;
    /** crm_system: scheduler e health (BYPASSRLS, só leitura). */
    systemDatabaseUrl: string;
    /** crm_owner: dono das tabelas, aplica as migrations. */
    migrateDatabaseUrl: string;
    /** Superusuário do container: só para montar e inspecionar dados nos testes. */
    superDatabaseUrl: string;
    redisUrl: string;
    /** Mailpit: recebe os e-mails por SMTP e os mostra pela API HTTP. */
    smtpUrl: string;
    mailpitUrl: string;
    /** RustFS com o bucket criado pelo mesmo script do Compose de dev. */
    s3Endpoint: string;
    mediaPublicUrl: string;
  }
}

const serverRoot = path.resolve(__dirname, '..');
const PASSWORDS = { owner: 'test-owner-pw', app: 'test-app-pw', system: 'test-system-pw' };
const S3 = { accessKey: 'crm-test-access', secretKey: 'crm-test-s3-secret', bucket: 'crm-media' };

/**
 * RustFS (ADR-013) + o `init-bucket.sh` do Compose: a política de leitura por chave e o CORS
 * testados são os mesmos de dev (FND-09.6).
 */
async function startStorage() {
  const network = await new Network().start();
  const rustfs = await new GenericContainer('rustfs/rustfs:1.0.7')
    .withNetwork(network)
    .withNetworkAliases('rustfs')
    .withEnvironment({
      RUSTFS_VOLUMES: '/data',
      RUSTFS_ADDRESS: '0.0.0.0:9000',
      RUSTFS_ACCESS_KEY: S3.accessKey,
      RUSTFS_SECRET_KEY: S3.secretKey,
    })
    .withExposedPorts(9000)
    .withWaitStrategy(Wait.forHttp('/health', 9000))
    .start();
  // Sem CRLF, mesmo num checkout do Windows: o `sh` do container não aceita.
  const initScript = readFileSync(path.resolve(serverRoot, '../../infra/s3/init-bucket.sh'), 'utf8');
  await new GenericContainer('amazon/aws-cli:2.42.7')
    .withNetwork(network)
    .withEnvironment({
      AWS_ACCESS_KEY_ID: S3.accessKey,
      AWS_SECRET_ACCESS_KEY: S3.secretKey,
      AWS_DEFAULT_REGION: 'us-east-1',
      BUCKET: S3.bucket,
      APP_URL: 'http://localhost:5173',
    })
    .withCopyContentToContainer([{ content: initScript.replaceAll('\r\n', '\n'), target: '/init-bucket.sh' }])
    .withEntrypoint(['sh', '/init-bucket.sh'])
    .withWaitStrategy(Wait.forOneShotStartup())
    .start();
  return {
    endpoint: `http://${rustfs.getHost()}:${rustfs.getMappedPort(9000)}`,
    stop: async () => {
      await rustfs.stop();
      await network.stop();
    },
  };
}

/**
 * Postgres com os mesmos roles do Compose de dev (infra/postgres/init-roles.sh) e as migrations
 * aplicadas como crm_owner — o mesmo caminho da produção. Redis real ao lado.
 */
export default async function setup(project: TestProject) {
  const [postgres, redis, mailpit, storage] = await Promise.all([
    new PostgreSqlContainer('postgres:17-alpine')
      .withEnvironment({
        CRM_OWNER_PASSWORD: PASSWORDS.owner,
        CRM_APP_PASSWORD: PASSWORDS.app,
        CRM_SYSTEM_PASSWORD: PASSWORDS.system,
      })
      .withCopyFilesToContainer([
        {
          source: path.resolve(serverRoot, '../../infra/postgres/init-roles.sh'),
          target: '/docker-entrypoint-initdb.d/10-init-roles.sh',
          mode: 0o755,
        },
      ])
      .start(),
    new RedisContainer('redis:7-alpine').start(),
    // A mesma imagem do Compose de dev.
    new GenericContainer('axllent/mailpit:v1.34.0')
      .withExposedPorts(1025, 8025)
      .withWaitStrategy(Wait.forHttp('/api/v1/info', 8025))
      .start(),
    startStorage(),
  ]);

  const urlFor = (user: string, password: string) =>
    `postgresql://${user}:${password}@${postgres.getHost()}:${postgres.getPort()}/${postgres.getDatabase()}`;

  const migrateDatabaseUrl = urlFor('crm_owner', PASSWORDS.owner);
  execSync('pnpm exec prisma migrate deploy', {
    cwd: serverRoot,
    env: { ...process.env, DATABASE_MIGRATE_URL: migrateDatabaseUrl },
    stdio: 'pipe',
  });

  project.provide('databaseUrl', urlFor('crm_app', PASSWORDS.app));
  project.provide('systemDatabaseUrl', urlFor('crm_system', PASSWORDS.system));
  project.provide('migrateDatabaseUrl', migrateDatabaseUrl);
  project.provide('superDatabaseUrl', postgres.getConnectionUri());
  project.provide('redisUrl', redis.getConnectionUrl());
  project.provide('smtpUrl', `smtp://${mailpit.getHost()}:${mailpit.getMappedPort(1025)}`);
  project.provide('mailpitUrl', `http://${mailpit.getHost()}:${mailpit.getMappedPort(8025)}`);

  project.provide('s3Endpoint', storage.endpoint);
  project.provide('mediaPublicUrl', `${storage.endpoint}/${S3.bucket}`);

  return async () => {
    await Promise.all([postgres.stop(), redis.stop(), mailpit.stop(), storage.stop()]);
  };
}
