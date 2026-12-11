/**
 * Teste de caos do motor (spec 02, tarefa 17): api, 2 workers e scheduler como processos de verdade
 * (o build em `dist`), Postgres e Redis em contêiner e a "rede" de caos compartilhada
 * (`child.cjs`). 1.000 destinos no mesmo minuto; no meio, SIGKILL de um worker durante os envios,
 * SIGKILL do scheduler durante o despacho e reinício do Redis (sem persistência) com jobs na fila.
 *
 * Rodar com `pnpm test:chaos` (fora do `pnpm test`; leva ~10 min por causa dos limitadores de saída
 * e do prazo de 5 min dos envios interrompidos).
 */
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { superClient } from '../db';
import { TEST_JWT_SECRET, TEST_TOKEN_ENCRYPTION_KEY, testEnv } from '../test-api';
import {
  ALWAYS_SECRET,
  type ChaosSeed,
  type Finding,
  ProcessFleet,
  redisDump,
  scanText,
  seedChaos,
  startRestartableRedis,
  waitFor,
} from './harness';

const TARGETS = Number(process.env.CHAOS_TARGETS ?? '1000');
const MINUTE = 60_000;

let db: PrismaClient;
let redis: Awaited<ReturnType<typeof startRestartableRedis>>;
let fleet: ProcessFleet;
let seed: ChaosSeed;
const findings: Finding[] = [];
const timeline: string[] = [];
const startedAt = Date.now();
const mark = (event: string) => timeline.push(`${((Date.now() - startedAt) / 1000).toFixed(0)}s ${event}`);

const countBy = async (status: string) =>
  (
    await db.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM post_targets WHERE id = ANY(${seed.targetIds}::uuid[]) AND status::text = ${status}`
  )[0]!.n;
const networkCount = async () =>
  Number((await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM chaos.network_posts`)[0]!.n);
const openCount = async () =>
  Number(
    (
      await db.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM post_targets
         WHERE id = ANY(${seed.targetIds}::uuid[]) AND status NOT IN ('PUBLISHED', 'FAILED')`
    )[0]!.n,
  );

beforeAll(async () => {
  db = superClient();
  await db.$executeRaw`CREATE SCHEMA IF NOT EXISTS chaos`;
  await db.$executeRaw`
    CREATE TABLE IF NOT EXISTS chaos.network_posts (
      target_id uuid NOT NULL,
      external_id text NOT NULL,
      platform text NOT NULL,
      at timestamptz NOT NULL DEFAULT clock_timestamp()
    )`;
  await db.$executeRaw`TRUNCATE chaos.network_posts`;

  redis = await startRestartableRedis();
  // Todos no mesmo minuto, um pouco à frente: dá tempo de os processos subirem.
  const runAt = new Date(Math.ceil((Date.now() + 2 * MINUTE) / MINUTE) * MINUTE);
  seed = await seedChaos(db, { targets: TARGETS, locations: 5, runAt });
  seed.secrets.push(...ALWAYS_SECRET, TEST_TOKEN_ENCRYPTION_KEY, TEST_JWT_SECRET, 'crm-test-s3-secret');

  fleet = new ProcessFleet({
    ...testEnv({ REDIS_URL: redis.url }),
    // O Instagram baixa a mídia por link assinado: precisa do endereço público do storage.
    STORAGE_PUBLIC_ENDPOINT: inject('s3Endpoint'),
    CHAOS_NETWORK_URL: inject('superDatabaseUrl'),
    CHAOS_LATENCY_MS: '200',
  });
  await Promise.all([
    fleet.start('api', 'api'),
    fleet.start('worker-a', 'worker'),
    fleet.start('worker-b', 'worker'),
    fleet.start('scheduler', 'scheduler'),
  ]);
  mark(`processos no ar; ${TARGETS} destinos para ${runAt.toISOString()}`);
}, 5 * MINUTE);

afterAll(async () => {
  await fleet?.stopAll();
  await redis?.container.stop();
  await db?.$disconnect();
  // Para conferência manual: a ordem dos eventos e onde ficaram os logs.
  console.log(['[chaos] linha do tempo:', ...timeline, `[chaos] logs em ${fleet?.logDir}`].join('\n'));
});

describe('[AGE-10.1] teste de caos do motor', () => {
  it(
    '[AGE-10.1] [AGE-10.2] [AGE-NF3] quedas de worker, scheduler e Redis não duplicam nem perdem destinos',
    async () => {
      // 1. Scheduler cai no meio do despacho: já há destino reservado e ainda há agendado.
      await waitFor(async () => (await countBy('QUEUED')) > 0n, 5 * MINUTE, 200);
      await fleet.kill('scheduler');
      mark(`SIGKILL do scheduler com ${await countBy('QUEUED')} destinos reservados`);
      await fleet.start('scheduler-2', 'scheduler');
      mark('scheduler de volta');

      // 2. Worker cai no meio dos envios.
      await waitFor(async () => (await networkCount()) >= Math.floor(TARGETS * 0.15), 10 * MINUTE);
      await fleet.kill('worker-a');
      mark(`SIGKILL do worker-a com ${await networkCount()} posts na rede`);
      await fleet.start('worker-a2', 'worker');
      mark('worker-a2 no ar');

      // 3. Redis reinicia (sem persistência) com jobs na fila.
      await waitFor(async () => (await networkCount()) >= Math.floor(TARGETS * 0.5), 10 * MINUTE);
      findings.push(...scanText('redis antes do reinício', await redisDump(redis.url), seed.secrets));
      await redis.restart();
      mark(`Redis reiniciado com ${await networkCount()} posts na rede`);

      // 4. Tudo encerra: prazo de 5 min dos envios interrompidos + limitadores de saída.
      await waitFor(async () => (await openCount()) === 0, 20 * MINUTE, 2_000);
      mark('todos os destinos encerrados');

      // Cada destino publicado exatamente uma vez, ou PUBLISH_UNCONFIRMED.
      const rows = await db.$queryRaw<
        {
          id: string;
          status: string;
          failure_reason: string | null;
          external_id: string | null;
          sent: bigint;
          ids: string[] | null;
        }[]
      >`
        SELECT t.id, t.status::text AS status, t.failure_reason::text AS failure_reason, t.external_id,
               count(n.target_id) AS sent, array_remove(array_agg(n.external_id), NULL) AS ids
          FROM post_targets t LEFT JOIN chaos.network_posts n ON n.target_id = t.id
         WHERE t.id = ANY(${seed.targetIds}::uuid[])
         GROUP BY t.id`;
      expect(rows).toHaveLength(TARGETS);
      const duplicated = rows.filter((r) => r.sent > 1n);
      const lost = rows.filter((r) => r.status !== 'PUBLISHED' && r.status !== 'FAILED');
      const wrongFailure = rows.filter(
        (r) => r.status === 'FAILED' && r.failure_reason !== 'PUBLISH_UNCONFIRMED',
      );
      const publishedWithoutPost = rows.filter(
        (r) => r.status === 'PUBLISHED' && (r.sent !== 1n || r.ids?.[0] !== r.external_id),
      );
      mark(
        `publicados ${rows.filter((r) => r.status === 'PUBLISHED').length}, sem confirmação ${
          rows.filter((r) => r.failure_reason === 'PUBLISH_UNCONFIRMED').length
        }`,
      );
      expect(duplicated.map((r) => r.id)).toEqual([]);
      expect(lost.map((r) => r.id)).toEqual([]);
      expect(wrongFailure.map((r) => `${r.id} ${r.failure_reason}`)).toEqual([]);
      expect(publishedWithoutPost.map((r) => r.id)).toEqual([]);
    },
    40 * MINUTE,
  );

  it(
    '[AGE-NF6] [AGE-12.2] logs, auditoria e jobs sem token, link assinado nem legenda',
    async () => {
      findings.push(...scanText('redis no fim', await redisDump(redis.url), seed.secrets));
      const audit = await db.$queryRaw<unknown[]>`
        SELECT a.* FROM audit_logs a WHERE a.agency_id = ${seed.agencyId}::uuid`;
      expect(audit.length).toBeGreaterThan(0);
      findings.push(
        ...scanText(
          'audit_logs',
          JSON.stringify(audit, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
          seed.secrets,
        ),
      );
      await fleet.stopAll();
      const logs = fleet.logs();
      expect(logs.length).toBeGreaterThanOrEqual(6);
      // Os logs existem de verdade (a varredura não passa por estarem vazios).
      expect(logs.some((log) => log.text.includes('publish_started'))).toBe(true);
      for (const log of logs) findings.push(...scanText(`log ${log.file}`, log.text, seed.secrets));
      expect(findings.map((f) => `${f.source}: ${f.secret.slice(0, 24)}`)).toEqual([]);
    },
    5 * MINUTE,
  );
});
