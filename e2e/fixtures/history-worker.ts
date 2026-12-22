/**
 * Worker do E2E do histórico das redes (spec 15). O E2E sobe só a api; a importação roda no worker,
 * e o adapter de métricas falso guarda os posts nativos em memória, por processo. Por isso este
 * arquivo sobe o worker do build (`apps/server/dist`, o mesmo que o `webServer` da api acabou de
 * gerar), com `NODE_ENV=test`, e põe no Instagram falso os posts nativos que o db-setup gravou em
 * `e2e/.e2e-data.json`. Nenhuma rede de verdade é chamada.
 *
 * Roda com o Node (tipos removidos na leitura), chamado pelo teste `tests/history.spec.ts`:
 *   node e2e/fixtures/history-worker.ts <arquivo-de-dados.json>
 * Escreve `HISTORY_WORKER_READY` na saída quando o consumidor está de pé. Fecha quando a entrada
 * padrão termina (o teste fecha o `stdin`: no Windows não há SIGTERM com tratamento) ou no SIGTERM.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

interface NativePostJson {
  externalId: string;
  publishedAt: string;
  caption: string;
  format: string;
  permalink: string | null;
  coverUrl: null;
  metrics: null;
}

interface FakeInsightsLike {
  reset(): void;
  nativePosts: Map<string, unknown[]>;
}

interface AppContext {
  get(token: unknown): unknown;
  close(): Promise<void>;
}

const HISTORY_WORKER_READY = 'HISTORY_WORKER_READY';

const dataFile = process.argv[2];
if (!dataFile) throw new Error('Uso: history-worker.ts <arquivo-de-dados.json>');
if (process.env['NODE_ENV'] !== 'test') throw new Error('O worker do E2E só roda com NODE_ENV=test.');

const dist = fileURLToPath(new URL('../../apps/server/dist/', import.meta.url));
const load = createRequire(`${dist}main.worker.js`);
load('reflect-metadata');
const { createWorker } = load(`${dist}app/bootstrap.js`) as { createWorker: () => Promise<AppContext> };
const { InsightsRegistry } = load(`${dist}integrations/social/insights/insights-registry.js`) as {
  InsightsRegistry: unknown;
};

const data = JSON.parse(readFileSync(dataFile, 'utf8')) as {
  history: { accountId: string; natives: NativePostJson[] };
};

const worker = await createWorker();
const registry = worker.get(InsightsRegistry) as { get(platform: string): FakeInsightsLike };
const instagram = registry.get('INSTAGRAM');
instagram.reset();
instagram.nativePosts.set(
  data.history.accountId,
  data.history.natives.map((post) => ({ ...post, publishedAt: new Date(post.publishedAt) })),
);
process.stdout.write(`${HISTORY_WORKER_READY}\n`);

const stop = () => {
  void worker.close().finally(() => process.exit(0));
};
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
process.stdin.once('end', stop);
process.stdin.resume();
