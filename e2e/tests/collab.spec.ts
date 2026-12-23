/**
 * Posts em colaboração no navegador (spec 16, tarefa 6): no composer, um post do Instagram com dois
 * colaboradores em chips (o @ da própria conta é recusado), o selo "Collab" no calendário e na Lista,
 * o filtro "Em colaboração", a publicação pelo publisher falso e os convites com status no post
 * publicado e nas Estatísticas. Sub-conta própria ("E2E Colaboração", só o Instagram, com grant e
 * uma foto pronta na biblioteca), um só login e uma só aba, em série.
 *
 * O E2E sobe só a api; a publicação e a coleta rodam no worker. Este arquivo sobe o worker do build
 * com `fixtures/collab-worker.ts`, que publica com o publisher falso e, a pedido, roda a coleta T+1h
 * com os convites no Instagram falso, e o fecha no fim. Screenshots em `E2E_SCREENSHOTS`.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { COLLAB_INVITE_STATUS_LABELS, COLLAB_MESSAGES } from '@crmsociais/shared';
import { E2E } from '../fixtures/constants';
import { readData, type E2EData } from '../fixtures/data';
import { ROOT, serverEnv } from '../fixtures/env';
import { brDate, calendarPath, dayCell, dayOf, login, newClient, spaGoto } from './helpers';

test.describe.configure({ mode: 'serial' });

const LOCATION = E2E.collabLocationId;
const CAPTION = `E2E post em collab ${Date.now()}`;
const COLLABORATORS = ['dra.ana', 'parceiro_saude'] as const;
const BADGE = `Em colaboração com ${COLLABORATORS.map((handle) => `@${handle}`).join(', ')}`;
const SHOTS = process.env['E2E_SCREENSHOTS'] ?? join('test-results', 'colaboracao-screenshots');
const READY = 'COLLAB_WORKER_READY';
let page: Page;
let data: E2EData;
let day: string;
let postId: string;
let worker: ChildProcess | undefined;
let workerLog = '';

const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Sobe o worker do E2E e espera o consumidor ficar de pé (ou o processo cair). */
function startWorker(): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(ROOT, 'e2e', 'fixtures', 'collab-worker.ts')], {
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

/** Pede ao worker a coleta T+1h com os convites dados e espera a resposta. */
function collectT1h(invites: { username: string; status: string }[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const from = workerLog.length;
    const timer = setInterval(() => {
      const reply = workerLog.slice(from);
      if (reply.includes(`COLLECTED ${postId}`)) {
        clearInterval(timer);
        resolve();
      } else if (reply.includes('COLLECT_FAILED')) {
        clearInterval(timer);
        reject(new Error(`Coleta do E2E falhou.\n${reply}`));
      }
    }, 200);
    worker!.stdin!.write(`collect ${E2E.agencyId} ${LOCATION} ${postId} ${JSON.stringify(invites)}\n`);
  });
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  data = readData();
  day = dayOf(data.monthA, 15);
  worker = await startWorker();
  page = await newClient(browser);
  await login(page, E2E.collabEmail, `/l/${LOCATION}/posts/novo?data=${day}&hora=14%3A00`);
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

test('[COL-01.1] [COL-01.2] [COL-01.4] cria no composer um post do Instagram com 2 colaboradores em chips', async () => {
  await page.getByRole('button', { name: 'Escolher contas' }).click();
  await page.getByRole('option', { name: new RegExp(escape(data.collab.accountName)) }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('list', { name: 'Contas escolhidas' })).toContainText(data.collab.accountName);
  await page.getByLabel('Legenda', { exact: true }).fill(CAPTION);

  await page.getByRole('button', { name: 'Da biblioteca' }).click();
  const library = page.getByRole('dialog', { name: 'Escolher da biblioteca' });
  await library.getByRole('button', { name: new RegExp(escape(data.collab.assetName)) }).click();
  await library.getByRole('button', { name: /Adicionar/ }).click();
  await expect(library).toBeHidden();

  const field = page.getByLabel('Colaboradores (até 3)');
  await expect(page.getByText(COLLAB_MESSAGES.INVITE_NOTE)).toBeVisible();
  // O @ inicial sai e tudo fica em minúsculas (COL-01.2).
  await field.fill('@Dra.Ana');
  await field.press('Enter');
  // O próprio @ da conta que publica é recusado, com a mensagem ao lado do campo.
  await field.fill(`@${data.collab.username}`);
  await field.press('Enter');
  await expect(page.getByText(COLLAB_MESSAGES.OWN_ACCOUNT)).toBeVisible();
  await field.fill('parceiro_saude');
  await field.press('Enter');
  await expect(page.getByText(COLLAB_MESSAGES.OWN_ACCOUNT)).toHaveCount(0);

  const chips = page.getByRole('list', { name: 'Colaboradores' });
  await expect(chips.getByRole('listitem')).toHaveCount(COLLABORATORS.length);
  for (const handle of COLLABORATORS) {
    await expect(chips.getByRole('button', { name: `Remover @${handle}` })).toBeVisible();
  }
  await shot('01-composer-colaboradores');

  await page.getByRole('button', { name: 'Agendar', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Agendar' });
  await dialog.getByLabel('Hora (24 h)').fill('14:00');
  await expect(dialog).toContainText(`${brDate(day)} às 14:00`);
  await dialog.getByRole('button', { name: 'Agendar' }).click();
  await expect(page.getByText('Post agendado.')).toBeVisible();
});

test('[COL-04.1] o calendário e a Lista mostram o selo "Collab" com os @ no rótulo', async () => {
  await spaGoto(page, calendarPath(LOCATION, 'mes', day));
  const card = dayCell(page, day).getByRole('link', { name: new RegExp(escape(CAPTION)) });
  await expect(card).toBeVisible();
  await expect(card.getByRole('img', { name: BADGE })).toHaveAttribute('title', BADGE);
  await shot('02-calendario-selo');

  await spaGoto(page, calendarPath(LOCATION, 'lista', data.monthA));
  const table = page.getByRole('table', { name: 'Posts' });
  const row = table.getByRole('row', { name: new RegExp(escape(CAPTION)) });
  await expect(row.getByRole('img', { name: BADGE })).toBeVisible();
  const plain = table.getByRole('row', { name: new RegExp(escape(data.collab.plainCaption)) });
  await expect(plain).toBeVisible();
  await expect(plain.getByRole('img', { name: /Em colaboração/ })).toHaveCount(0);
});

test('[COL-04.2] o filtro "Em colaboração" separa os posts em collab na Lista', async () => {
  const table = page.getByRole('table', { name: 'Posts' });
  const filter = page.getByLabel('Em colaboração', { exact: true });
  await filter.selectOption('yes');
  await expect(page).toHaveURL(/colab=sim/);
  await expect(table.getByRole('row', { name: new RegExp(escape(CAPTION)) })).toBeVisible();
  await expect(table.getByText(data.collab.plainCaption)).toHaveCount(0);
  await shot('03-lista-filtro-sim');

  await filter.selectOption('no');
  await expect(page).toHaveURL(/colab=nao/);
  await expect(table.getByRole('row', { name: new RegExp(escape(data.collab.plainCaption)) })).toBeVisible();
  await expect(table.getByText(CAPTION)).toHaveCount(0);
});

test('[COL-03.2] publica pelo fluxo falso e mostra os convites com status no post publicado', async () => {
  await spaGoto(page, calendarPath(LOCATION, 'mes', day));
  const card = dayCell(page, day).getByRole('link', { name: new RegExp(escape(CAPTION)) });
  const href = await card.getAttribute('href');
  expect(href).toMatch(new RegExp(`/l/${LOCATION}/posts/[0-9a-f-]{36}`));
  postId = href!.split('/posts/')[1]!.split('?')[0]!;
  await spaGoto(page, href!);

  await page.getByRole('button', { name: 'Publicar agora' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Publicar agora?' });
  await expect(confirm.getByRole('list', { name: 'Contas de destino' })).toContainText(
    data.collab.accountName,
  );
  await confirm.getByRole('button', { name: 'Publicar agora' }).click();
  await expect(page.getByText('Post enviado para publicação.')).toBeVisible();

  // O worker publica com o publisher falso; a coleta T+1h lê os convites (COL-03.1).
  await collectT1h([
    { username: COLLABORATORS[0], status: 'ACCEPTED' },
    { username: COLLABORATORS[1], status: 'PENDING' },
  ]);

  await spaGoto(page, `/l/${LOCATION}/posts/${postId}`);
  const panel = page.getByRole('region', { name: 'Destinos do post' });
  const invites = panel.getByRole('list', { name: 'Convites de colaboração' });
  await expect(invites).toBeVisible();
  const ana = invites.getByRole('listitem').filter({ hasText: `@${COLLABORATORS[0]}` });
  const partner = invites.getByRole('listitem').filter({ hasText: `@${COLLABORATORS[1]}` });
  await expect(ana).toContainText(COLLAB_INVITE_STATUS_LABELS.ACCEPTED);
  await expect(ana).toContainText('lido em');
  await expect(partner).toContainText(COLLAB_INVITE_STATUS_LABELS.PENDING);
  await expect(panel).toContainText(COLLAB_MESSAGES.INVITE_HINT);
  await invites.scrollIntoViewIfNeeded();
  await shot('04-post-publicado-convites');
});

test('[COL-04.1] [COL-04.2] as Estatísticas mostram o selo e filtram os posts em colaboração', async () => {
  await spaGoto(page, `/l/${LOCATION}/estatisticas?colab=sim`);
  const posts = page.getByRole('region', { name: 'Posts publicados' });
  const row = posts.getByRole('row', { name: new RegExp(escape(CAPTION)) });
  await expect(row).toBeVisible();
  await expect(row.getByRole('img', { name: BADGE })).toBeVisible();
  await shot('05-estatisticas-collab');

  await page.getByLabel('Em colaboração', { exact: true }).selectOption('no');
  await expect(page).toHaveURL(/colab=nao/);
  await expect(posts.getByText(CAPTION)).toHaveCount(0);
});
