/**
 * Processo filho do teste de caos (spec 02, tarefa 17): sobe o build (`dist`) como `api`, `worker` ou
 * `scheduler`, como em produção, com duas trocas só deste teste:
 * - os logs saem em JSON no nível `debug` (com `NODE_ENV=test` o pino fica mudo), com a mesma
 *   máscara de produção: é ela que a varredura de segredos confere;
 * - o publisher de toda rede é a "rede" de caos: cada post que sai fica em `chaos.network_posts`, no
 *   Postgres de teste e fora do RLS, compartilhado por todos os processos. O `verify` consulta essa
 *   tabela, como o Instagram e o TikTok consultam a rede.
 */
/* eslint-disable @typescript-eslint/no-require-imports -- processo filho CommonJS: carrega o build (`dist`) */
require('reflect-metadata');
const { randomUUID } = require('node:crypto');
const path = require('node:path');

const dist = path.resolve(__dirname, '../../dist');
const role = process.argv[2];
if (!['api', 'worker', 'scheduler'].includes(role)) throw new Error(`papel desconhecido: ${role}`);

const logger = require(path.join(dist, 'common/logging/logger.js'));
const buildPino = logger.buildPinoHttpOptions;
logger.buildPinoHttpOptions = (env) => ({ ...buildPino({ ...env, NODE_ENV: 'production' }), level: 'debug' });

const { PrismaPg } = require('@prisma/adapter-pg');
const { PrismaClient } = require(path.join(dist, 'generated/prisma/client.js'));
const network = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.CHAOS_NETWORK_URL }),
});

const latencyMs = Number(process.env.CHAOS_LATENCY_MS ?? '200');
const commentMarker = process.env.CHAOS_COMMENT_MARKER ?? '';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class ChaosNetworkPublisher {
  constructor(platform) {
    this.platform = platform;
  }

  async publish(context) {
    await sleep(latencyMs);
    // O Instagram baixa a mídia por link assinado: o link existe aqui e não pode vazar para log nem job.
    for (const media of context.target.media) await media.signedUrl();
    await context.markSendStarted();
    const externalId = `chaos-${this.platform.toLowerCase()}-${randomUUID()}`;
    await context.saveState({ remoteId: externalId });
    // Janelas em que um SIGKILL deixa o envio no meio: antes e depois de o post existir na rede.
    await sleep(50);
    await network.$executeRaw`
      INSERT INTO chaos.network_posts (target_id, external_id, platform)
      VALUES (${context.target.id}::uuid, ${externalId}, ${this.platform})`;
    await sleep(50);
    return { externalId, permalink: `https://social.invalid/${externalId}` };
  }

  async verify(context) {
    const rows = await network.$queryRaw`
      SELECT external_id FROM chaos.network_posts WHERE target_id = ${context.target.id}::uuid ORDER BY at LIMIT 1`;
    if (rows.length === 0) return { status: 'NOT_PUBLISHED' };
    const externalId = rows[0].external_id;
    return { status: 'PUBLISHED', result: { externalId, permalink: `https://social.invalid/${externalId}` } };
  }

  /**
   * Primeiro comentário (spec 03, tarefa 8): cada comentário que sai fica em `chaos.network_comments`,
   * com o post a que respondeu. O texto não é guardado, só se trazia o marcador esperado.
   */
  async publishComment({ comment, markSendStarted }) {
    await sleep(latencyMs);
    await markSendStarted();
    const externalId = `chaos-comment-${randomUUID()}`;
    await sleep(50);
    await network.$executeRaw`
      INSERT INTO chaos.network_comments (target_id, post_external_id, external_id, platform, text_ok)
      VALUES (${comment.targetId}::uuid, ${comment.postExternalId}, ${externalId}, ${this.platform},
              ${commentMarker !== '' && comment.text.includes(commentMarker)})`;
    await sleep(50);
    return { externalId, permalink: `https://social.invalid/comment/${externalId}` };
  }

  /** Como o Instagram e o Facebook: lista os comentários do post e procura o da conta. */
  async verifyComment({ comment }) {
    const rows = await network.$queryRaw`
      SELECT external_id FROM chaos.network_comments
       WHERE target_id = ${comment.targetId}::uuid AND post_external_id = ${comment.postExternalId}
       ORDER BY at LIMIT 1`;
    if (rows.length === 0) return { status: 'NOT_PUBLISHED' };
    const externalId = rows[0].external_id;
    return {
      status: 'PUBLISHED',
      result: { externalId, permalink: `https://social.invalid/comment/${externalId}` },
    };
  }
}

const { PublisherRegistry } = require(
  path.join(dist, 'integrations/social/publishers/publisher-registry.js'),
);
const publishers = new Map();
PublisherRegistry.prototype.get = function get(platform) {
  if (!publishers.has(platform)) publishers.set(platform, new ChaosNetworkPublisher(platform));
  return publishers.get(platform);
};

const { createApi, createScheduler, createWorker } = require(path.join(dist, 'app/bootstrap.js'));
const { parseEnv } = require(path.join(dist, 'config/env.js'));

async function main() {
  if (role === 'api') {
    const app = await createApi(parseEnv(process.env));
    await app.listen(0, '127.0.0.1');
  } else if (role === 'worker') {
    await createWorker();
  } else {
    await createScheduler();
  }
  process.stdout.write(`${JSON.stringify({ chaos: 'ready', role, pid: process.pid })}\n`);
}

main().catch((error) => {
  process.stderr.write(`${JSON.stringify({ chaos: 'boot_failed', role, error: String(error?.name) })}\n`);
  process.exit(1);
});
