/**
 * Filas evergreen no navegador (spec 11, tarefa 6): criar a fila pelo menu "Filas" com dois horários,
 * adicionar um post pelo composer, ver o item e os horários preenchidos nas próximas 4 semanas, o
 * ícone "Post da fila" no calendário e pausar a fila. Sub-conta própria ("E2E Filas", só o Facebook
 * falso), um só login e uma só aba, em série. Screenshots em `E2E_SCREENSHOTS` (padrão: test-results).
 */
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { localDate } from '@crmsociais/shared';
import { E2E } from '../fixtures/constants';
import { calendarPath, login, newClient, spaGoto } from './helpers';

test.describe.configure({ mode: 'serial' });

const LOCATION = E2E.queuesLocationId;
const SHOTS = process.env['E2E_SCREENSHOTS'] ?? join('test-results', 'queues-screenshots');
const STAMP = Date.now();
const QUEUE_NAME = `Dicas E2E ${STAMP}`;
const CAPTION = `Dica de saúde da fila ${STAMP}`;
let page: Page;
/** Caminho da tela da fila criada no primeiro cenário. */
let queueUrl: string;
/** Instante (ISO) do primeiro horário preenchido do plano. */
let firstFilledAt: string;

/** Só a área visível: o `fullPage` do Chromium redimensiona a janela e o composer troca de layout. */
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });

const plan = () => page.getByRole('region', { name: 'Próximas 4 semanas' });
/** Horários preenchidos do plano: o link para o post leva a legenda. */
const filledSlots = () =>
  plan()
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: CAPTION }) });

test.beforeAll(async ({ browser }) => {
  page = await newClient(browser);
  await login(page, E2E.queuesEmail, `/l/${LOCATION}/calendario`);
});

test.afterAll(async () => {
  await page.context().close();
});

test('[FIL-01.1] cria a fila pelo menu "Filas" com dois horários na semana', async () => {
  await page.getByRole('link', { name: 'Filas', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/l/${LOCATION}/filas$`));
  await expect(page.getByRole('heading', { name: 'Filas', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Nova fila' }).first().click();

  const dialog = page.getByRole('dialog', { name: 'Nova fila' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Nome').fill(QUEUE_NAME);
  // Terça 10:00 e quinta 15:00.
  await dialog.getByLabel('Dia do horário 1').selectOption('2');
  await dialog.getByLabel('Hora do horário 1').fill('10:00');
  await dialog.getByRole('button', { name: 'Adicionar horário' }).click();
  await dialog.getByLabel('Dia do horário 2').selectOption('4');
  await dialog.getByLabel('Hora do horário 2').fill('15:00');
  await expect(dialog).toContainText('2 publicações por semana');
  // Com um item só, 7 dias deixam o mesmo post voltar a cada semana (o padrão de 30 usaria um horário).
  await dialog.getByLabel('Intervalo mínimo entre repetições (dias)').fill('7');
  await shot('01-nova-fila');
  await dialog.getByRole('button', { name: 'Criar fila' }).click();

  await expect(page).toHaveURL(new RegExp(`/l/${LOCATION}/filas/[0-9a-f-]{36}$`));
  await expect(page.getByRole('heading', { name: QUEUE_NAME, level: 1 })).toBeVisible();
  await expect(page.getByLabel('Dia do horário 1')).toHaveValue('2');
  await expect(page.getByLabel('Hora do horário 2')).toHaveValue('15:00');
  await expect(page.getByText('Nenhum item na fila')).toBeVisible();
  queueUrl = new URL(page.url()).pathname;
});

test('[FIL-02.1] "Adicionar post" abre o composer e "Adicionar à fila" cria o item', async () => {
  await page.getByRole('link', { name: 'Adicionar post' }).click();
  await expect(page).toHaveURL(new RegExp(`/l/${LOCATION}/posts/novo\\?fila=`));
  await page.getByRole('button', { name: 'Escolher contas' }).click();
  await page.getByRole('option', { name: /Página E2E/ }).click();
  await page.keyboard.press('Escape');
  await page.getByLabel('Legenda', { exact: true }).fill(CAPTION);
  // Em modo fila, "Adicionar à fila" é o botão principal e "Agendar" sai.
  await expect(page.getByRole('button', { name: 'Agendar', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Adicionar à fila' }).click();

  const dialog = page.getByRole('dialog', { name: 'Adicionar à fila' });
  await expect(dialog).toBeVisible();
  // A fila da URL já vem marcada.
  await expect(dialog.getByRole('radio', { name: new RegExp(QUEUE_NAME) })).toBeChecked();
  await shot('02-adicionar-a-fila');
  await dialog.getByRole('button', { name: 'Adicionar à fila' }).click();

  await expect(page.getByText(`Post adicionado à fila ${QUEUE_NAME}.`)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${queueUrl}$`));
  const items = page.getByRole('list', { name: 'Itens da fila, na ordem' });
  // Só os itens de primeiro nível (cada um tem a lista "Redes" dentro).
  await expect(items.locator(':scope > li')).toHaveCount(1);
  await expect(items).toContainText(CAPTION);
  await expect(items).toContainText(/Usado \d+ vez/);
});

test('[FIL-03.1] [FIL-04.1] as próximas 4 semanas mostram os horários preenchidos com o post', async () => {
  await plan().scrollIntoViewIfNeeded();
  // Dois horários por semana e um item com intervalo de 7 dias: um horário preenchido por semana.
  await expect(filledSlots().first()).toBeVisible();
  const filled = await filledSlots().count();
  expect(filled).toBeGreaterThanOrEqual(3);
  expect(filled).toBeLessThanOrEqual(5);
  for (const slot of await filledSlots().all()) {
    await expect(slot).toContainText('Agendado');
    await expect(slot.getByRole('list', { name: 'Redes' })).toContainText('Facebook');
  }
  // O outro horário da semana fica vazio: o item está dentro do intervalo mínimo (FIL-03.3, FIL-03.4).
  await expect(plan().getByText('Vazio: nenhum item disponível').first()).toBeVisible();
  firstFilledAt = (await filledSlots().first().locator('time').getAttribute('datetime'))!;
  expect(firstFilledAt).toBeTruthy();
  // Horários de terça 10:00 e quinta 15:00, no fuso da sub-conta.
  for (const time of await filledSlots().locator('time').allInnerTexts()) {
    expect(time).toMatch(/^(Ter \d{2}\/\d{2} 10:00|Qui \d{2}\/\d{2} 15:00)$/);
  }
  await shot('03-plano-preenchido');
});

test('[FIL-04.2] o calendário marca o post da fila com o ícone "Post da fila"', async () => {
  const day = localDate(new Date(firstFilledAt), 'America/Sao_Paulo');
  await spaGoto(page, calendarPath(LOCATION, 'lista', day));
  const rows = page.getByRole('table', { name: 'Posts' }).getByRole('row', { name: new RegExp(CAPTION) });
  await expect(rows.first()).toBeVisible();
  await expect(rows.first().getByRole('img', { name: 'Post da fila' })).toBeVisible();
  await shot('04-lista-post-da-fila');

  await spaGoto(page, calendarPath(LOCATION, 'mes', day));
  const cards = page
    .getByRole('grid', { name: 'Posts do mês' })
    .getByRole('link', { name: new RegExp(CAPTION) });
  await expect(cards.first()).toBeVisible();
  await expect(cards.first().getByRole('img', { name: 'Post da fila' })).toBeVisible();
  await shot('05-mes-post-da-fila');

  // O detalhe do post mostra "Da fila: <nome>" com link para a fila.
  await cards.first().click();
  await expect(page).toHaveURL(new RegExp(`/l/${LOCATION}/posts/[0-9a-f-]{36}`));
  await expect(page.getByText('Da fila:')).toBeVisible();
  await page.getByRole('link', { name: QUEUE_NAME }).click();
  await expect(page).toHaveURL(new RegExp(`${queueUrl}$`));
});

test('[FIL-01.4] pausar a fila tira os horários preenchidos do plano e retomar preenche de novo', async () => {
  await expect(filledSlots().first()).toBeVisible();
  await page.getByRole('button', { name: 'Pausar' }).click();
  await expect(page.getByText('Fila pausada.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retomar' })).toBeVisible();
  await expect(filledSlots()).toHaveCount(0);
  await expect(page.getByRole('heading', { name: QUEUE_NAME, level: 1 })).toBeVisible();
  await expect(page.getByText('Pausada', { exact: true }).first()).toBeVisible();
  await shot('06-fila-pausada');

  // Os posts que ninguém mexeu saíram do calendário (a sub-conta só tinha os da fila).
  const day = localDate(new Date(firstFilledAt), 'America/Sao_Paulo');
  await spaGoto(page, calendarPath(LOCATION, 'lista', day));
  await expect(page.getByText('Nenhum post neste período').first()).toBeVisible();
  await expect(page.getByRole('row', { name: new RegExp(CAPTION) })).toHaveCount(0);

  await spaGoto(page, queueUrl);
  await page.getByRole('button', { name: 'Retomar' }).click();
  await expect(page.getByText('Fila retomada.', { exact: false })).toBeVisible();
  await expect(filledSlots().first()).toBeVisible();
  expect(await filledSlots().count()).toBeGreaterThanOrEqual(3);
});
