/**
 * Histórico das redes no navegador (spec 15, tarefa 7): em Contas, "Importar histórico" (12 meses)
 * do Instagram falso, acompanhar até "Concluída", ver os posts no calendário com o selo "Publicado
 * na rede", abrir um no composer em modo leitura e ver nas Estatísticas a origem e o marco "Na
 * importação". Sub-conta própria ("E2E Histórico", só o Instagram, com grant), um só login e uma só
 * aba, em série.
 *
 * O E2E sobe só a api; a importação roda no worker. Este arquivo sobe o worker do build com
 * `fixtures/history-worker.ts`, que põe os posts nativos do db-setup no adapter falso (que guarda
 * tudo em memória, por processo), e o fecha no fim. Screenshots em `E2E_SCREENSHOTS`.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  localDate,
  METRIC_STAGE_LABELS,
  NATIVE_POSTS_METRICS_NOTE,
  POST_ORIGIN_LABELS,
} from '@crmsociais/shared';
import { E2E } from '../fixtures/constants';
import { DATA_FILE, readData, type E2EData, type E2ENativePost } from '../fixtures/data';
import { ROOT, serverEnv } from '../fixtures/env';
import { calendarPath, dayCell, login, newClient, spaGoto } from './helpers';

test.describe.configure({ mode: 'serial' });

const LOCATION = E2E.historyLocationId;
const TZ = 'America/Sao_Paulo';
const SHOTS = process.env['E2E_SCREENSHOTS'] ?? join('test-results', 'historico-screenshots');
const READY = 'HISTORY_WORKER_READY';
let page: Page;
let data: E2EData;
let worker: ChildProcess | undefined;
let workerLog = '';

const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const nativeOf = (key: string): E2ENativePost => {
  const found = data.history.natives.find((post) => post.externalId === `e2e-historico-${key}`);
  if (!found) throw new Error(`Post nativo ${key} ausente nos dados do E2E.`);
  return found;
};
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Sobe o worker do E2E e espera o consumidor ficar de pé (ou o processo cair). */
function startWorker(): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(ROOT, 'e2e', 'fixtures', 'history-worker.ts'), DATA_FILE], {
      cwd: ROOT,
      env: { ...process.env, ...serverEnv() },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => reject(new Error(`Worker do E2E não subiu.\n${workerLog}`)), 90_000);
    child.stdout.on('data', (chunk: Buffer) => {
      workerLog += chunk.toString();
      if (workerLog.includes(READY)) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      workerLog += chunk.toString();
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Worker do E2E saiu (código ${code}).\n${workerLog}`));
    });
  });
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  data = readData();
  worker = await startWorker();
  page = await newClient(browser);
  await login(page, E2E.historyEmail, `/l/${LOCATION}/contas`);
});

test.afterAll(async () => {
  await page?.context().close();
  if (worker && worker.exitCode === null) {
    const exited = new Promise((resolve) => worker!.once('exit', resolve));
    worker.stdin?.end();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
    if (worker.exitCode === null) worker.kill();
  }
});

test('[HIS-01.1] [HIS-01.5] [HIS-02.2] importa 12 meses em Contas e acompanha até "Concluída"', async () => {
  const name = data.history.accountName;
  await expect(page.getByRole('heading', { name: 'Contas conectadas', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: `Importar histórico de ${name}` }).click();

  const dialog = page.getByRole('dialog', { name: `Importar o histórico de ${name}` });
  await expect(dialog.getByRole('radio', { name: 'Últimos 12 meses' })).toBeChecked();
  await expect(dialog).toContainText('Os posts entram como somente leitura; as métricas são as de hoje');
  await dialog.getByRole('button', { name: 'Importar', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(`Importação do histórico de ${name} iniciada.`)).toBeVisible();

  // Consulta a cada 5 s enquanto roda (HIS-01.5); o worker do E2E termina em poucos segundos.
  const line = page.getByRole('group', { name: `Histórico de ${name}` });
  await expect(line.getByText('Concluída', { exact: true })).toBeVisible({ timeout: 45_000 });
  // 5 posts nos 12 meses (o de 400 dias fica de fora); o já publicado pelo CRM é ignorado (HIS-02.2).
  await expect(line).toContainText('5 posts encontrados · 4 importados · 1 ignorado · 90 dias de histórico');
  await expect(line).toContainText('Início');
  await expect(line).toContainText('Fim');
  await expect(line.getByRole('button', { name: /Cancelar/ })).toHaveCount(0);
  await shot('01-contas-importacao-concluida');
});

test('[HIS-02.9] [HIS-02.2] os posts importados aparecem no calendário com o selo "Publicado na rede"', async () => {
  const reel = nativeOf('reel');
  const reelDay = localDate(new Date(reel.publishedAt), TZ);
  await spaGoto(page, calendarPath(LOCATION, 'mes', reelDay));
  await expect(page.getByRole('grid', { name: 'Posts do mês' })).toBeVisible();
  const card = dayCell(page, reelDay).getByRole('link', { name: new RegExp(escape(reel.caption)) });
  await expect(card).toBeVisible();
  await expect(card).toContainText(POST_ORIGIN_LABELS.NATIVE);
  await shot('02-calendario-nativo');

  // O post publicado pelo CRM continua com a legenda dele; a da rede não entrou (HIS-02.2).
  const crm = nativeOf('publicado-pelo-crm');
  const crmDay = localDate(new Date(crm.publishedAt), TZ);
  await spaGoto(page, calendarPath(LOCATION, 'mes', crmDay));
  const own = dayCell(page, crmDay).getByRole('link', {
    name: new RegExp(escape(data.history.systemCaption)),
  });
  await expect(own).toBeVisible();
  await expect(own).not.toContainText(POST_ORIGIN_LABELS.NATIVE);
  await expect(page.getByText(crm.caption)).toHaveCount(0);

  // O de 400 dias, fora do período, não entrou.
  const outside = nativeOf('fora');
  await spaGoto(page, calendarPath(LOCATION, 'lista', localDate(new Date(outside.publishedAt), TZ)));
  await expect(page.getByText(outside.caption)).toHaveCount(0);
});

test('[HIS-02.9] [HIS-02.7] o post importado abre no composer em modo leitura', async () => {
  const reel = nativeOf('reel');
  const reelDay = localDate(new Date(reel.publishedAt), TZ);
  await spaGoto(page, calendarPath(LOCATION, 'mes', reelDay));
  const card = dayCell(page, reelDay).getByRole('link', { name: new RegExp(escape(reel.caption)) });
  const href = await card.getAttribute('href');
  expect(href).toMatch(new RegExp(`/l/${LOCATION}/posts/[0-9a-f-]{36}`));
  await spaGoto(page, href!);

  const notice = page.getByRole('region', { name: 'Publicado na rede' });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('somente leitura');
  await expect(notice.getByRole('link', { name: 'Ver na rede' })).toHaveAttribute('href', reel.permalink!);
  const caption = page.getByLabel('Legenda', { exact: true });
  await expect(caption).toHaveValue(reel.caption);
  await expect(caption).not.toBeEditable();
  // Nada a agendar: sem a validação de envio (o Reel sem capa não pede mídia).
  await expect(page.getByText(/problemas? para corrigir/)).toHaveCount(0);
  // Sem agendar, publicar nem enviar à aprovação.
  await expect(page.getByRole('button', { name: 'Agendar', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Publicar agora/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Enviar para aprovação/ })).toHaveCount(0);
  await shot('03-composer-leitura');
});

test('[HIS-03.3] [HIS-02.6] as Estatísticas mostram a origem "Publicado na rede" e o marco "Na importação"', async () => {
  await spaGoto(page, `/l/${LOCATION}/estatisticas`);
  await expect(page.getByText(`${NATIVE_POSTS_METRICS_NOTE}.`)).toBeVisible();

  const posts = page.getByRole('region', { name: 'Posts publicados' });
  for (const key of ['reel', 'foto', 'carrossel']) {
    const row = posts.getByRole('row', { name: new RegExp(escape(nativeOf(key).caption)) });
    await expect(row).toBeVisible();
    await expect(row).toContainText(POST_ORIGIN_LABELS.NATIVE);
    await expect(row).toContainText(METRIC_STAGE_LABELS.IMPORT);
  }
  // O de 200 dias fica fora do período padrão (30 dias).
  await expect(posts.getByText(nativeOf('antigo').caption)).toHaveCount(0);

  const breakdown = page.getByRole('region', { name: 'Desempenho por' });
  await breakdown.getByRole('tab', { name: 'Origem' }).click();
  const byOrigin = breakdown.getByRole('table', { name: /Desempenho por origem/ });
  await expect(byOrigin.getByRole('row', { name: new RegExp(POST_ORIGIN_LABELS.NATIVE) })).toBeVisible();
  await posts.scrollIntoViewIfNeeded();
  await shot('04-estatisticas-origem-e-marco');
});
