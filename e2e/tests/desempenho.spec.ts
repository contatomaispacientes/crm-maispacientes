/**
 * CMP-NF1: a visão Mês com 500 posts na sub-conta abre em até 1,5 s (p95 de 10 aberturas).
 * Cada abertura é um carregamento completo da página do Mês (recupera a sessão pelo cookie,
 * carrega a sub-conta, as contas e o intervalo do mês) até a última célula com posts aparecer.
 * Mais uma de aquecimento, fora da conta. Cada abertura usa um cliente novo (IP próprio): o refresh conta por IP (5/min, ADR-003).
 */
import { expect, test } from '@playwright/test';
import { E2E } from '../fixtures/constants';
import { readData } from '../fixtures/data';
import { calendarPath, dayCell, dayOf, login, newClient } from './helpers';

const RUNS = 10;
const BUDGET_MS = 1_500;

test('[CMP-NF1] Mês com 500 posts abre em até 1,5 s (p95 de 10 aberturas)', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const { monthA } = readData();
  const monthUrl = calendarPath(E2E.volumeLocationId, 'mes', monthA);
  // O último dia com posts (28) traz a contagem do mês inteiro: 500 / 28 → 17 ou 18 por dia.
  const lastDay = dayOf(monthA, 28);
  const samples: number[] = [];

  // Uma abertura de aquecimento fora da conta: a primeira depois de subir a api paga o pool de
  // conexões e os planos do Postgres, que um usuário de verdade não paga.
  for (let run = -1; run < RUNS; run += 1) {
    const page = await newClient(browser);
    // O login cai em outra tela; o tempo medido é só o da abertura do Mês.
    await login(page, E2E.perfEmail, `/l/${E2E.volumeLocationId}/midia`);
    const start = Date.now();
    await page.goto(monthUrl);
    await expect(dayCell(page, lastDay)).toHaveAccessibleName(/\d+ posts$/, { timeout: 15_000 });
    await expect(page.getByRole('button', { name: /^Ver mais \d+ posts de / }).first()).toBeVisible();
    if (run >= 0) samples.push(Date.now() - start);
    await page.context().close();
  }

  const sorted = [...samples].sort((a, b) => a - b);
  const p95 = sorted[Math.ceil(0.95 * sorted.length) - 1]!;
  const summary = `Mês com ${E2E.volumePosts} posts: p95 ${p95} ms; mediana ${sorted[Math.floor(sorted.length / 2)]} ms; amostras ${samples.join(', ')} ms`;
  testInfo.annotations.push({ type: 'CMP-NF1', description: summary });
  console.log(summary);
  expect(p95).toBeLessThanOrEqual(BUDGET_MS);
});
