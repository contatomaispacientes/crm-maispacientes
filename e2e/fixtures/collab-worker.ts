/**
 * Worker do E2E da colaboração (spec 16). O E2E sobe só a api; o "Publicar agora" enfileira o envio
 * em `publish-instagram`, e este processo (o worker do build, `apps/server/dist`, com `NODE_ENV=test`)
 * o consome com o publisher falso. Nenhuma rede de verdade é chamada.
 *
 * A coleta T+1h não espera 1 h: o teste escreve na entrada padrão
 *   collect <agencyId> <locationId> <postId> <json dos convites>
 * e este processo espera o destino do Instagram ficar `PUBLISHED`, recua `published_at` em 61 min,
 * põe os convites no Instagram falso (`collabValues`, pelo id da mídia) e roda a coleta do marco T+1h
 * pelo mesmo `MetricsCollectService` do worker (métricas e depois os convites, COL-03.1). Responde
 * `COLLECTED <postId>` ou `COLLECT_FAILED <motivo>`.
 *
 *   node e2e/fixtures/collab-worker.ts
 * Escreve `COLLAB_WORKER_READY` quando o consumidor está de pé. Fecha quando a entrada padrão termina
 * (o teste fecha o `stdin`: no Windows não há SIGTERM com tratamento) ou no SIGTERM.
 */
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

interface AppContext {
  get(token: unknown): unknown;
  close(): Promise<void>;
}

interface TargetRow {
  id: string;
  status: string;
  externalId: string | null;
}

interface PrismaLike {
  db: {
    postTarget: {
      findFirst(args: unknown): Promise<TargetRow | null>;
      update(args: unknown): Promise<unknown>;
    };
  };
}

interface FakeInsightsLike {
  collabValues: Map<string, { username: string; status: string }[]>;
}

const COLLAB_WORKER_READY = 'COLLAB_WORKER_READY';
const PUBLISH_WAIT_MS = 45_000;

if (process.env['NODE_ENV'] !== 'test') throw new Error('O worker do E2E só roda com NODE_ENV=test.');

const dist = fileURLToPath(new URL('../../apps/server/dist/', import.meta.url));
const load = createRequire(`${dist}main.worker.js`);
load('reflect-metadata');
const { createWorker } = load(`${dist}app/bootstrap.js`) as { createWorker: () => Promise<AppContext> };
const { InsightsRegistry } = load(`${dist}integrations/social/insights/insights-registry.js`) as {
  InsightsRegistry: unknown;
};
const { MetricsCollectService } = load(`${dist}modules/metrics/collect.service.js`) as {
  MetricsCollectService: unknown;
};
const { AppPrismaService } = load(`${dist}prisma/app-prisma.service.js`) as { AppPrismaService: unknown };
const { runInTenant } = load(`${dist}common/tenant/tenant-context.js`) as {
  runInTenant: <T>(tenant: { agencyId: string; locationId: string }, fn: () => Promise<T>) => Promise<T>;
};

const worker = await createWorker();
const instagram = (worker.get(InsightsRegistry) as { get(platform: string): FakeInsightsLike }).get(
  'INSTAGRAM',
);
const collect = worker.get(MetricsCollectService) as {
  collectPost(job: {
    agencyId: string;
    locationId: string;
    targetId: string;
    stage: string;
  }): Promise<string>;
};
const prisma = worker.get(AppPrismaService) as PrismaLike;
process.stdout.write(`${COLLAB_WORKER_READY}\n`);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function collectT1h(agencyId: string, locationId: string, postId: string, invites: string) {
  return runInTenant({ agencyId, locationId }, async () => {
    const where = { postId, locationId, platform: 'INSTAGRAM' };
    const select = { id: true, status: true, externalId: true };
    let target = await prisma.db.postTarget.findFirst({ where, select });
    for (const until = Date.now() + PUBLISH_WAIT_MS; target?.status !== 'PUBLISHED' && Date.now() < until;) {
      await sleep(500);
      target = await prisma.db.postTarget.findFirst({ where, select });
    }
    if (!target || target.status !== 'PUBLISHED' || !target.externalId) {
      throw new Error(`destino não publicado (${target?.status ?? 'ausente'})`);
    }
    await prisma.db.postTarget.update({
      where: { id: target.id },
      data: { publishedAt: new Date(Date.now() - 61 * 60_000) },
    });
    instagram.collabValues.set(
      target.externalId,
      JSON.parse(invites) as { username: string; status: string }[],
    );
    return collect.collectPost({ agencyId, locationId, targetId: target.id, stage: 'T1H' });
  });
}

const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  const [command, agencyId, locationId, postId, ...rest] = line.trim().split(' ');
  if (command !== 'collect' || !agencyId || !locationId || !postId) return;
  collectT1h(agencyId, locationId, postId, rest.join(' ') || '[]')
    .then((outcome) => {
      process.stdout.write(
        outcome === 'COLLECTED' ? `COLLECTED ${postId}\n` : `COLLECT_FAILED coleta ${outcome}\n`,
      );
    })
    .catch((error: unknown) => {
      process.stdout.write(`COLLECT_FAILED ${error instanceof Error ? error.message : 'erro'}\n`);
    });
});

const stop = () => {
  void worker.close().finally(() => process.exit(0));
};
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
lines.once('close', stop);
