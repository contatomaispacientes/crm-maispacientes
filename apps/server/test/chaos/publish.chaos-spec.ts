/**
 * Teste de caos do motor (spec 02, tarefa 17): api, 2 workers e scheduler como processos de verdade
 * (o build em `dist`), Postgres e Redis em contêiner e a "rede" de caos compartilhada
 * (`child.cjs`). 1.000 destinos no mesmo minuto; no meio, SIGKILL de um worker durante os envios,
 * SIGKILL do scheduler durante o despacho e reinício do Redis (sem persistência) com jobs na fila.
 * Spec 03, tarefa 8: metade dos destinos (Instagram e Facebook) tem primeiro comentário, e os
 * workers caem também no meio do envio dos comentários.
 *
 * Rodar com `pnpm test:chaos` (fora do `pnpm test`; leva ~10 min por causa dos limitadores de saída
 * e do prazo de 5 min dos envios interrompidos).
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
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
  resetChaosNetwork,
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
const networkComments = async () =>
  Number((await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM chaos.network_comments`)[0]!.n);
/** Comentários depois do ponto sem volta: um SIGKILL agora deixa o envio no meio. */
const commentsInFlight = async () =>
  Number(
    (
      await db.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM post_comments WHERE status = 'SENDING' AND send_started_at IS NOT NULL`
    )[0]!.n,
  );
const openComments = async () =>
  Number(
    (
      await db.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM post_comments
         WHERE target_id = ANY(${seed.commentTargetIds}::uuid[]) AND status NOT IN ('PUBLISHED', 'FAILED')`
    )[0]!.n,
  );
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
  await resetChaosNetwork(db);

  redis = await startRestartableRedis();
  // Todos no mesmo minuto, um pouco à frente: dá tempo de os processos subirem.
  const runAt = new Date(Math.ceil((Date.now() + 2 * MINUTE) / MINUTE) * MINUTE);
  seed = await seedChaos(db, { targets: TARGETS, locations: 5, runAt, comments: true });
  seed.secrets.push(...ALWAYS_SECRET, TEST_TOKEN_ENCRYPTION_KEY, TEST_JWT_SECRET, 'crm-test-s3-secret');

  fleet = new ProcessFleet({
    ...testEnv({ REDIS_URL: redis.url }),
    // O Instagram baixa a mídia por link assinado: precisa do endereço público do storage.
    STORAGE_PUBLIC_ENDPOINT: inject('s3Endpoint'),
    CHAOS_NETWORK_URL: inject('superDatabaseUrl'),
    CHAOS_LATENCY_MS: '200',
    CHAOS_COMMENT_MARKER: seed.commentMarker,
  });
  await Promise.all([
    fleet.start('api', 'api'),
    fleet.start('worker-a', 'worker'),
    fleet.start('worker-b', 'worker'),
    fleet.start('scheduler', 'scheduler'),
  ]);
  mark(
    `processos no ar; ${TARGETS} destinos (${seed.commentTargetIds.length} com comentário) para ${runAt.toISOString()}`,
  );
}, 5 * MINUTE);

afterAll(async () => {
  await fleet?.stopAll();
  await redis?.container.stop();
  await db?.$disconnect();
  // Para conferência manual: a ordem dos eventos e onde ficaram os logs (também em `timeline.txt`,
  // porque o vitest pode não mostrar o console do `afterAll`).
  const report = ['[chaos] linha do tempo:', ...timeline, `[chaos] logs em ${fleet?.logDir}`].join('\n');
  if (fleet) writeFileSync(path.join(fleet.logDir, 'timeline.txt'), report);
  console.log(report);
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

      // 2b. Spec 03: os dois workers caem no meio do envio de comentários (depois do ponto sem volta).
      await waitFor(
        async () =>
          (await networkComments()) >= Math.floor(seed.commentTargetIds.length * 0.15) &&
          (await commentsInFlight()) > 0,
        10 * MINUTE,
        100,
      );
      const inFlight = await commentsInFlight();
      await Promise.all([fleet.kill('worker-a2'), fleet.kill('worker-b')]);
      mark(
        `SIGKILL dos dois workers com ${inFlight} comentários em envio e ${await networkComments()} na rede`,
      );
      await Promise.all([fleet.start('worker-a3', 'worker'), fleet.start('worker-b2', 'worker')]);
      mark('worker-a3 e worker-b2 no ar');

      // 3. Redis reinicia (sem persistência) com jobs na fila.
      await waitFor(async () => (await networkCount()) >= Math.floor(TARGETS * 0.5), 10 * MINUTE);
      findings.push(...scanText('redis antes do reinício', await redisDump(redis.url), seed.secrets));
      await redis.restart();
      mark(`Redis reiniciado com ${await networkCount()} posts na rede`);

      // 4. Tudo encerra: prazo de 5 min dos envios interrompidos + limitadores de saída.
      await waitFor(async () => (await openCount()) === 0, 20 * MINUTE, 2_000);
      mark('todos os destinos encerrados');
      // Comentários: prazo de 2 min dos envios interrompidos + verificação + nova tentativa.
      await waitFor(async () => (await openComments()) === 0, 20 * MINUTE, 2_000);
      mark('todos os comentários encerrados');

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
    '[CMP-NF6] [CMP-11.3] [CMP-11.6] cada comentário sai no máximo uma vez; os que não saem ficam FAILED com motivo',
    async () => {
      const rows = await db.$queryRaw<
        {
          target_id: string;
          target_status: string;
          target_external_id: string | null;
          with_comment: boolean;
          status: string | null;
          external_id: string | null;
          failure_message: string | null;
          attempt: number | null;
          sent: bigint;
          ids: string[] | null;
          post_ids: string[] | null;
          text_ok: boolean[] | null;
        }[]
      >`
        SELECT t.id AS target_id, t.status::text AS target_status, t.external_id AS target_external_id,
               t.id = ANY(${seed.commentTargetIds}::uuid[]) AS with_comment,
               c.status::text AS status, c.external_id, c.failure_message, c.attempt,
               count(n.target_id) AS sent, array_remove(array_agg(n.external_id), NULL) AS ids,
               array_remove(array_agg(n.post_external_id), NULL) AS post_ids,
               array_remove(array_agg(n.text_ok), NULL) AS text_ok
          FROM post_targets t
          LEFT JOIN post_comments c ON c.target_id = t.id
          LEFT JOIN chaos.network_comments n ON n.target_id = t.id
         WHERE t.id = ANY(${seed.targetIds}::uuid[])
         GROUP BY t.id, c.target_id`;
      expect(rows).toHaveLength(TARGETS);

      // Comentário só nasce em destino publicado e com texto; todo destino publicado com texto tem o seu.
      const unexpected = rows.filter(
        (r) => r.status !== null && (!r.with_comment || r.target_status !== 'PUBLISHED'),
      );
      const missing = rows.filter(
        (r) => r.with_comment && r.target_status === 'PUBLISHED' && r.status === null,
      );
      const withComment = rows.filter((r) => r.status !== null);
      const duplicated = withComment.filter((r) => r.sent > 1n);
      const open = withComment.filter((r) => r.status !== 'PUBLISHED' && r.status !== 'FAILED');
      const failedWithoutReason = withComment.filter((r) => r.status === 'FAILED' && !r.failure_message);
      const publishedWrong = withComment.filter(
        (r) =>
          r.status === 'PUBLISHED' &&
          (r.sent !== 1n || r.ids?.[0] !== r.external_id || r.post_ids?.[0] !== r.target_external_id),
      );
      // A "rede" recebeu o texto efetivo (comentário-base ou ajuste do destino) e nada sem dono.
      const wrongText = withComment.filter((r) => r.text_ok?.some((ok) => !ok));
      const orphan = rows.filter((r) => r.status === null && r.sent > 0n);

      const published = withComment.filter((r) => r.status === 'PUBLISHED').length;
      const failed = withComment.filter((r) => r.status === 'FAILED');
      const retried = withComment.filter((r) => (r.attempt ?? 0) > 1).length;
      const reasons = [...new Set(failed.map((r) => r.failure_message))].join(' | ');
      mark(
        `comentários: ${withComment.length} criados, ${published} publicados, ${failed.length} FAILED${
          reasons ? ` (${reasons})` : ''
        }, ${retried} com mais de uma tentativa`,
      );
      expect(withComment.length).toBeGreaterThan(0);
      expect(unexpected.map((r) => r.target_id)).toEqual([]);
      expect(missing.map((r) => r.target_id)).toEqual([]);
      expect(duplicated.map((r) => r.target_id)).toEqual([]);
      expect(open.map((r) => `${r.target_id} ${r.status}`)).toEqual([]);
      expect(failedWithoutReason.map((r) => r.target_id)).toEqual([]);
      expect(publishedWrong.map((r) => r.target_id)).toEqual([]);
      expect(wrongText.map((r) => r.target_id)).toEqual([]);
      expect(orphan.map((r) => r.target_id)).toEqual([]);
    },
    5 * MINUTE,
  );

  it(
    '[AGE-NF6] [AGE-12.2] [CMP-NF6] logs, auditoria e jobs sem token, link assinado, legenda nem comentário',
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
      // Spec 03 (CMP-NF6): os comentários também passaram pelos logs, sem o texto deles.
      const comments = logs.filter((log) => log.text.includes('comment_done')).length;
      const verified = logs.reduce((n, log) => n + log.text.split('comment_verify_done').length - 1, 0);
      mark(`logs: ${comments} processos com comment_done; ${verified} verificações de comentário`);
      expect(comments).toBeGreaterThan(0);
      for (const log of logs) findings.push(...scanText(`log ${log.file}`, log.text, seed.secrets));
      expect(findings.map((f) => `${f.source}: ${f.secret.slice(0, 24)}`)).toEqual([]);
    },
    5 * MINUTE,
  );
});
