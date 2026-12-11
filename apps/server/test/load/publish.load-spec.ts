/**
 * Teste de carga do motor (spec 02, tarefa 18): o harness do caos (`test/chaos`), sem quedas. Dois
 * workers e o scheduler a partir do build, Postgres e Redis em contêiner, a "rede" falsa com 200 ms de
 * latência e a mistura de redes da agência (46% Instagram, 46% Facebook, 6% TikTok, 2% YouTube).
 *
 * 1. Pico: 500 destinos no mesmo minuto.
 * 2. Sustentado: 1.000 destinos por hora por 3 horas em tempo comprimido (`LOAD_HOUR_MS`, padrão 6 min:
 *    10× a taxa real), e a fila tem de estar vazia ao fim de cada hora.
 *
 * O atraso é o do AGE-NF1: `started_at - run_at`, gravados no destino. Rodar com `pnpm test:load:publish`
 * (fora do `pnpm test`; leva ~25 min). O resumo sai no console e em `<logs>/load-report.json`.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client';
import {
  type LoadPlatform,
  ProcessFleet,
  resetChaosNetwork,
  seedLoad,
  startRestartableRedis,
  waitFor,
} from '../chaos/harness';
import { superClient } from '../db';
import { testEnv } from '../test-api';

const MINUTE = 60_000;
const PEAK = Number(process.env.LOAD_PEAK ?? '500');
const PER_HOUR = Number(process.env.LOAD_PER_HOUR ?? '1000');
const HOURS = Number(process.env.LOAD_HOURS ?? '3');
const HOUR_MS = Number(process.env.LOAD_HOUR_MS ?? String(6 * MINUTE));
/** Folga para o último destino da hora terminar (latência da rede + ciclo do dispatcher). */
const HOUR_GRACE_MS = MINUTE;

/** Mistura em blocos de 50: 23 Instagram, 23 Facebook, 3 TikTok, 1 YouTube, intercalados. */
const MIX: LoadPlatform[] = Array.from({ length: 50 }, (_, i): LoadPlatform => {
  if (i % 50 === 25) return 'YOUTUBE';
  if (i % 50 === 10 || i % 50 === 30 || i % 50 === 45) return 'TIKTOK';
  return i % 2 === 0 ? 'INSTAGRAM' : 'FACEBOOK';
});
const platformOf = (i: number) => MIX[i % MIX.length]!;
/** Contas por rede: no pico padrão, 5 destinos por conta, abaixo do limite por conta (TikTok 6). */
const ACCOUNTS: Record<LoadPlatform, number> = { INSTAGRAM: 46, FACEBOOK: 46, TIKTOK: 6, YOUTUBE: 2 };

interface Stats {
  total: number;
  published: number;
  successRate: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  byPlatform: Record<string, { total: number; p99: number }>;
  /** AGE-05.4: publicados sem `run_at`, `started_at` e `published_at` em ordem. */
  missingTimes: number;
}

let db: PrismaClient;
let redis: Awaited<ReturnType<typeof startRestartableRedis>>;
let fleet: ProcessFleet;
const report: Record<string, unknown> = {};

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

async function statsOf(ids: string[]): Promise<Stats> {
  const rows = await db.$queryRaw<
    {
      platform: string;
      status: string;
      lag_ms: number | null;
      has_times: boolean;
    }[]
  >`
    SELECT platform::text AS platform, status::text AS status,
           (extract(epoch FROM (started_at - run_at)) * 1000)::float8 AS lag_ms,
           (run_at IS NOT NULL AND started_at IS NOT NULL AND published_at IS NOT NULL
             AND published_at >= started_at) AS has_times
      FROM post_targets WHERE id = ANY(${ids}::uuid[])`;
  const published = rows.filter((r) => r.status === 'PUBLISHED');
  const lags = published.map((r) => r.lag_ms!).sort((a, b) => a - b);
  const byPlatform: Stats['byPlatform'] = {};
  for (const platform of new Set(published.map((r) => r.platform))) {
    const own = published
      .filter((r) => r.platform === platform)
      .map((r) => r.lag_ms!)
      .sort((a, b) => a - b);
    byPlatform[platform] = { total: own.length, p99: Math.round(percentile(own, 99)) };
  }
  return {
    total: rows.length,
    published: published.length,
    successRate: published.length / rows.length,
    p50: Math.round(percentile(lags, 50)),
    p95: Math.round(percentile(lags, 95)),
    p99: Math.round(percentile(lags, 99)),
    max: Math.round(lags.at(-1) ?? Number.NaN),
    byPlatform,
    missingTimes: published.filter((r) => !r.has_times).length,
  };
}

const openBefore = async (ids: string[], until: Date) =>
  Number(
    (
      await db.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM post_targets
         WHERE id = ANY(${ids}::uuid[]) AND run_at < ${until} AND status NOT IN ('PUBLISHED', 'FAILED')`
    )[0]!.n,
  );

/** Cada destino saiu uma vez na rede (sem duplicidade, AGE-NF3 de brinde). */
const duplicates = async () =>
  Number(
    (
      await db.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM (
          SELECT target_id FROM chaos.network_posts GROUP BY target_id HAVING count(*) > 1) d`
    )[0]!.n,
  );

const nextMinute = (afterMs: number) => new Date(Math.ceil((Date.now() + afterMs) / MINUTE) * MINUTE);
const sleepUntil = (at: Date) =>
  new Promise((resolve) => setTimeout(resolve, Math.max(0, at.getTime() - Date.now())));

beforeAll(async () => {
  db = superClient();
  await resetChaosNetwork(db);
  redis = await startRestartableRedis();
  fleet = new ProcessFleet({
    ...testEnv({ REDIS_URL: redis.url }),
    STORAGE_PUBLIC_ENDPOINT: inject('s3Endpoint'),
    CHAOS_NETWORK_URL: inject('superDatabaseUrl'),
    CHAOS_LATENCY_MS: '200',
  });
  await Promise.all([
    fleet.start('worker-a', 'worker'),
    fleet.start('worker-b', 'worker'),
    fleet.start('scheduler', 'scheduler'),
  ]);
}, 5 * MINUTE);

afterAll(async () => {
  await fleet?.stopAll();
  await redis?.container.stop();
  await db?.$disconnect();
  if (fleet) writeFileSync(path.join(fleet.logDir, 'load-report.json'), JSON.stringify(report, null, 2));
  console.log(`[load] resultado:\n${JSON.stringify(report, null, 2)}\n[load] logs em ${fleet?.logDir}`);
});

describe('[AGE-NF1] teste de carga do motor', () => {
  it(
    '[AGE-NF1] [AGE-NF4] [AGE-05.2] [AGE-05.4] pico de 500 destinos no mesmo minuto: p99 ≤ 60 s e sucesso ≥ 99,5%',
    async () => {
      const runAt = nextMinute(2 * MINUTE);
      const ids = await seedLoad(db, {
        locations: 20,
        accounts: ACCOUNTS,
        targets: Array.from({ length: PEAK }, (_, i) => ({ platform: platformOf(i), runAt })),
      });
      await sleepUntil(runAt);
      await waitFor(
        async () => (await openBefore(ids, new Date(runAt.getTime() + 1))) === 0,
        10 * MINUTE,
        1_000,
      );

      const stats = await statsOf(ids);
      report.peak = { targets: PEAK, runAt: runAt.toISOString(), ...stats };
      expect(stats.missingTimes).toBe(0);
      expect(stats.p99).toBeLessThanOrEqual(60_000);
      expect(stats.successRate).toBeGreaterThanOrEqual(0.995);
      expect(await duplicates()).toBe(0);
    },
    20 * MINUTE,
  );

  it(
    '[AGE-NF2] [AGE-NF4] 1.000 destinos por hora por 3 horas (tempo comprimido): fila vazia ao fim de cada hora',
    async () => {
      const start = nextMinute(2 * MINUTE);
      const total = PER_HOUR * HOURS;
      const step = HOUR_MS / PER_HOUR;
      const ids = await seedLoad(db, {
        locations: 20,
        accounts: ACCOUNTS,
        targets: Array.from({ length: total }, (_, i) => ({
          platform: platformOf(i),
          runAt: new Date(start.getTime() + Math.floor(i * step)),
        })),
      });

      const backlog: number[] = [];
      for (let hour = 1; hour <= HOURS; hour += 1) {
        const hourEnd = new Date(start.getTime() + hour * HOUR_MS);
        await sleepUntil(new Date(hourEnd.getTime() + HOUR_GRACE_MS));
        backlog.push(await openBefore(ids, hourEnd));
      }

      const stats = await statsOf(ids);
      report.sustained = {
        perHour: PER_HOUR,
        hours: HOURS,
        hourMs: HOUR_MS,
        backlogAtHourEnd: backlog,
        ...stats,
      };
      expect(backlog).toEqual(Array.from({ length: HOURS }, () => 0));
      expect(stats.missingTimes).toBe(0);
      expect(stats.p99).toBeLessThanOrEqual(60_000);
      expect(stats.successRate).toBeGreaterThanOrEqual(0.995);
      expect(await duplicates()).toBe(0);
    },
    HOURS * HOUR_MS + 15 * MINUTE,
  );
});
