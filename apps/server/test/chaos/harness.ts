/**
 * Peças do teste de caos (spec 02, tarefa 17): massa de dados, Redis que pode ser reiniciado,
 * processos filhos (api, workers, scheduler) e a varredura de segredos.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream, mkdirSync, readdirSync, readFileSync, type WriteStream } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Redis from 'ioredis';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { SecretCipher } from '../../src/common/security/secret-cipher';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { TEST_TOKEN_ENCRYPTION_KEY } from '../test-api';

const CHILD = path.resolve(__dirname, 'child.cjs');

// ---------------------------------------------------------------------------------------------
// Redis

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

/**
 * Redis com porta fixa no host (o reinício mantém o endereço) e **sem persistência**: reiniciar perde
 * a fila inteira, o pior caso para a recuperação da Regra 5.6 (a produção tem AOF).
 */
export async function startRestartableRedis() {
  const port = await freePort();
  const container = await new GenericContainer('redis:7-alpine')
    .withCommand(['redis-server', '--save', '', '--appendonly', 'no', '--maxmemory-policy', 'noeviction'])
    .withExposedPorts({ container: 6379, host: port })
    .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
    .start();
  const url = `redis://127.0.0.1:${port}`;
  return {
    url,
    container,
    async restart() {
      await container.restart();
      await waitFor(async () => {
        const client = new Redis(url, {
          lazyConnect: true,
          maxRetriesPerRequest: 0,
          retryStrategy: () => null,
        });
        try {
          await client.connect();
          return (await client.ping()) === 'PONG';
        } catch {
          return false;
        } finally {
          client.disconnect();
        }
      }, 60_000);
    },
  };
}

export async function waitFor(
  check: () => Promise<boolean>,
  timeoutMs: number,
  intervalMs = 500,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`condição não atingida em ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

// ---------------------------------------------------------------------------------------------
// Processos

export type Role = 'api' | 'worker' | 'scheduler';

export class ProcessFleet {
  readonly logDir = path.join(os.tmpdir(), `crm-chaos-${Date.now()}`);
  private readonly running = new Map<string, { child: ChildProcess; log: WriteStream }>();
  private sequence = 0;

  constructor(private readonly env: Record<string, string>) {
    mkdirSync(this.logDir, { recursive: true });
  }

  /** Sobe um processo e espera a linha `ready` (o Nest terminou o `init`). */
  async start(name: string, role: Role): Promise<void> {
    this.sequence += 1;
    const log = createWriteStream(
      path.join(this.logDir, `${String(this.sequence).padStart(2, '0')}-${name}.log`),
    );
    const child = spawn(process.execPath, ['--enable-source-maps', CHILD, role], {
      env: { ...process.env, ...this.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout!.pipe(log, { end: false });
    child.stderr!.pipe(log, { end: false });
    this.running.set(name, { child, log });
    await new Promise<void>((resolve, reject) => {
      let buffer = '';
      const timer = setTimeout(
        () => reject(new Error(`${name} não subiu em 60 s (log em ${this.logDir})`)),
        60_000,
      );
      child.stdout!.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        if (buffer.includes('"chaos":"ready"')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`${name} saiu com ${code} antes de subir (log em ${this.logDir})`));
      });
    });
  }

  /** Queda abrupta: sem desligamento ordenado, sem terminar o job em andamento. */
  async kill(name: string): Promise<void> {
    const entry = this.running.get(name);
    if (!entry) throw new Error(`${name} não está rodando`);
    const exited = new Promise((resolve) => entry.child.once('exit', resolve));
    entry.child.kill('SIGKILL');
    await exited;
    entry.log.end();
    this.running.delete(name);
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.running.keys()].map((name) => this.kill(name)));
  }

  /** Tudo o que os processos escreveram, inclusive os que caíram. */
  logs(): { file: string; text: string }[] {
    return readdirSync(this.logDir).map((file) => ({
      file,
      text: readFileSync(path.join(this.logDir, file), 'utf8'),
    }));
  }
}

// ---------------------------------------------------------------------------------------------
// Massa de dados

export interface ChaosSeed {
  agencyId: string;
  targetIds: string[];
  /** Textos que não podem aparecer em log, auditoria nem job. */
  secrets: string[];
}

/**
 * `targets` destinos no mesmo minuto (`runAt`), metade texto no Facebook e metade foto no
 * Instagram, espalhados por `locations` sub-contas com 5 contas de cada rede. Já preparados
 * (`prepared_version = 1`): a preparação não é o assunto aqui e dobraria os jobs na fila.
 */
export async function seedChaos(
  db: PrismaClient,
  options: { targets: number; locations: number; runAt: Date },
): Promise<ChaosSeed> {
  const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY });
  const runId = randomUUID().slice(0, 8);
  const captionMarker = `LEGENDA-SIGILOSA-${runId}`;
  const secrets = [captionMarker];
  const agencyId = randomUUID();
  await db.agency.create({ data: { id: agencyId, name: `Agência caos ${runId}` } });
  const user = await db.user.create({
    data: { agencyId, name: 'Social media', email: `caos-${runId}@teste.local`, agencyRole: 'OWNER' },
  });

  const accounts: {
    locationId: string;
    accountId: string;
    platform: 'FACEBOOK' | 'INSTAGRAM';
    assetId: string;
  }[] = [];
  for (let l = 0; l < options.locations; l += 1) {
    const locationId = randomUUID();
    await db.location.create({ data: { id: locationId, agencyId, name: `Clínica caos ${l} ${runId}` } });
    const assetId = randomUUID();
    await db.asset.create({
      data: {
        id: assetId,
        locationId,
        kind: 'IMAGE',
        fileName: 'foto.jpg',
        storageKey: `locations/${locationId}/assets/${assetId}`,
        mime: 'image/jpeg',
        sizeBytes: 500_000n,
        width: 1080,
        height: 1350,
        status: 'READY',
        createdBy: user.id,
      },
    });
    const grantToken = `token-do-grant-${randomUUID()}`;
    secrets.push(grantToken);
    const grant = await db.socialGrant.create({
      data: {
        locationId,
        authProvider: 'META_FACEBOOK',
        externalUserId: `pessoa-${randomUUID()}`,
        status: 'ACTIVE',
        accessTokenEnc: cipher.encrypt(grantToken),
        scopes: ['pages_manage_posts', 'instagram_content_publish'],
        createdByUserId: user.id,
      },
    });
    for (let a = 0; a < 10; a += 1) {
      const platform = a % 2 === 0 ? 'FACEBOOK' : 'INSTAGRAM';
      const pageToken = `token-da-pagina-${randomUUID()}`;
      secrets.push(pageToken);
      const account = await db.socialAccount.create({
        data: {
          locationId,
          grantId: grant.id,
          platform,
          authProvider: 'META_FACEBOOK',
          type: platform === 'FACEBOOK' ? 'FACEBOOK_PAGE' : 'INSTAGRAM_BUSINESS',
          externalId: `conta-${randomUUID()}`,
          name: `Conta ${a}`,
          accessTokenEnc: cipher.encrypt(pageToken),
          status: 'ACTIVE',
          statusChangedAt: new Date(),
          connectedAt: new Date(),
          connectedByUserId: user.id,
        },
      });
      accounts.push({ locationId, accountId: account.id, platform, assetId });
    }
  }

  const posts = [];
  const media = [];
  const targets = [];
  for (let i = 0; i < options.targets; i += 1) {
    const account = accounts[i % accounts.length]!;
    const postId = randomUUID();
    posts.push({
      id: postId,
      locationId: account.locationId,
      caption: `Dica de saúde ${i} ${captionMarker}`,
      createdBy: user.id,
    });
    if (account.platform === 'INSTAGRAM') {
      media.push({ postId, locationId: account.locationId, assetId: account.assetId, position: 0 });
    }
    targets.push({
      id: randomUUID(),
      postId,
      locationId: account.locationId,
      accountId: account.accountId,
      platform: account.platform,
      format: account.platform === 'FACEBOOK' ? ('TEXT' as const) : ('PHOTO' as const),
      options: {},
      status: 'SCHEDULED' as const,
      runAt: options.runAt,
      preparedVersion: 1,
    });
  }
  await db.post.createMany({ data: posts });
  if (media.length > 0) await db.postMedia.createMany({ data: media });
  await db.postTarget.createMany({ data: targets });
  return { agencyId, targetIds: targets.map((t) => t.id), secrets };
}

// ---------------------------------------------------------------------------------------------
// Varredura de segredos (AGE-NF6)

/** Marcas de link assinado do S3/R2 e os segredos do ambiente de teste. */
export const ALWAYS_SECRET = ['X-Amz-Signature', 'X-Amz-Credential'];

export interface Finding {
  source: string;
  secret: string;
}

export function scanText(source: string, text: string, secrets: string[]): Finding[] {
  return secrets.filter((secret) => text.includes(secret)).map((secret) => ({ source, secret }));
}

/** Todo valor guardado no Redis do BullMQ (dados, resultado e motivo de cada job, eventos). */
export async function redisDump(url: string): Promise<string> {
  const client = new Redis(url, { maxRetriesPerRequest: 3 });
  const parts: string[] = [];
  try {
    let cursor = '0';
    do {
      const [next, keys] = await client.scan(cursor, 'COUNT', 500);
      cursor = next;
      for (const key of keys) {
        const type = await client.type(key);
        parts.push(key);
        if (type === 'hash') parts.push(JSON.stringify(await client.hgetall(key)));
        else if (type === 'string') parts.push((await client.get(key)) ?? '');
        else if (type === 'list') parts.push(JSON.stringify(await client.lrange(key, 0, -1)));
        else if (type === 'zset') parts.push(JSON.stringify(await client.zrange(key, 0, -1)));
        else if (type === 'set') parts.push(JSON.stringify(await client.smembers(key)));
        else if (type === 'stream') parts.push(JSON.stringify(await client.xrange(key, '-', '+')));
      }
    } while (cursor !== '0');
  } finally {
    client.disconnect();
  }
  return parts.join('\n');
}

export type { StartedTestContainer };
